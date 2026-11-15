import { compress, compressSync, decompress } from '../../infrastructure/storage/storage.js';
import type { SqlRow } from '../../infrastructure/database/database.js';
import { scalar } from '../../infrastructure/database/codec.js';
import {
  array,
  integer,
  object,
  optionalObject,
  parseJson,
  stringifyJson,
  text,
  type JsonObject,
} from '../../shared/json.js';
import { dbTime, epoch, fromDbTime, fromEpoch, optionalTime } from '../../shared/time.js';

export const CommentFlag = { TOP: 1, UP_LIKE: 2, UP_REPLY: 4 } as const;
export type ReplyItem = [JsonObject, number];

/** 置顶评论不占普通评论数量配额，重复项及其标志由准备阶段合并。 */
export function collectReplies(pages: JsonObject[], limit: number | null): ReplyItem[] {
  const items: ReplyItem[] = [];
  let kept = 0;
  const add = (value: unknown, top: boolean) => {
    const reply = object(value),
      action = optionalObject(reply.up_action);
    items.push([
      reply,
      (top ? CommentFlag.TOP : 0) | (action.like ? CommentFlag.UP_LIKE : 0) | (action.reply ? CommentFlag.UP_REPLY : 0),
    ]);
  };

  for (const page of pages) {
    for (const reply of array(page.top_replies)) add(reply, true);
    const replies = array(page.replies);
    for (const reply of limit === null ? replies : replies.slice(0, Math.max(0, limit - kept))) {
      add(reply, false);
      kept++;
    }
  }

  return items;
}

/** 入库前已完成内容解码和压缩，member 独立用于更新用户资料。 */
export interface PreparedComment {
  row: SqlRow;
  member: JsonObject;
}

function uncompressedComments(items: ReplyItem[], now: string): (PreparedComment & { raw: Buffer })[] {
  const merged = new Map<bigint, ReplyItem>();
  for (const [reply, flags] of items) {
    if (!reply.rpid || !reply.oid) continue;
    const id = integer(reply.rpid);
    // 同批重复评论采用最后一份原始数据，置顶和 UP 主互动标志按位合并。
    merged.set(id, [reply, (merged.get(id)?.[1] ?? 0) | flags]);
  }

  return [...merged].map(([rpid, [reply, flags]]) => {
    const ctime = integer(reply.ctime || 0),
      raw = { ...reply };
    delete raw.replies;
    return {
      member: optionalObject(reply.member),
      raw: Buffer.from(stringifyJson(raw)),
      row: {
        rpid,
        type: integer(reply.type || 1),
        oid: integer(reply.oid),
        root: integer(reply.root || 0),
        parent: integer(reply.parent || 0),
        dialog: integer(reply.dialog || 0),
        mid: reply.mid ? integer(reply.mid) : null,
        content: text(optionalObject(reply.content).message),
        like: integer(reply.like || 0),
        ctime: ctime ? dbTime(fromEpoch(Number(ctime))) : null,
        reply_count: integer(reply.rcount || reply.count || 0),
        flags,
        first_seen_at: dbTime(now),
        last_seen_at: dbTime(now),
      },
    };
  });
}

/** 压缩在写事务外完成；嵌套预览不重复落入 raw_json_zst，子回复由全量抓取独立入库。 */
export async function prepareComments(items: ReplyItem[], now: string): Promise<PreparedComment[]> {
  return Promise.all(
    uncompressedComments(items, now).map(async ({ raw, ...entry }) => ({
      ...entry,
      row: { ...entry.row, raw_json_zst: await compress(raw) },
    })),
  );
}

/** 离线重建逐文件处理，保持单视频同步事务，同时避免把全部历史评论预加载进内存。 */
export function prepareCommentsSync(items: ReplyItem[], now: string): PreparedComment[] {
  return uncompressedComments(items, now).map(({ raw, ...entry }) => ({
    ...entry,
    row: { ...entry.row, raw_json_zst: compressSync(raw) },
  }));
}

export const snapshotTotal = (pages: JsonObject[]): bigint | null => {
  const value = optionalObject(pages[0]?.cursor).all_count;
  return value === undefined || value === null ? null : integer(value);
};

/** 缺失原始字段返回空对象，损坏的压缩内容或 JSON 仍上抛，不能伪装成正常空内容。 */
export async function rawReply(row: SqlRow): Promise<JsonObject> {
  if (!(row.raw_json_zst instanceof Buffer) || !row.raw_json_zst.length) return {};

  const value = parseJson((await decompress(row.raw_json_zst)).toString('utf8'));
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** 返回正文和媒体元信息，不拼接 HTML；正文沿用首次捕获值，互动标志读取最新记录。 */
export async function commentJson(row: SqlRow): Promise<JsonObject> {
  const raw = await rawReply(row),
    content = optionalObject(raw.content),
    flags = Number(row.flags);

  const emotes = Object.fromEntries(
    Object.entries(optionalObject(content.emote)).flatMap(([name, item]) =>
      item && typeof item === 'object' && !Array.isArray(item) ? [[name, text(item.url)]] : [],
    ),
  );
  const pictures = array(content.pictures).flatMap((value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? [{ src: value.img_src ?? null, width: value.img_width ?? null, height: value.img_height ?? null }]
      : [],
  );

  return {
    rpid: String(row.rpid),
    oid: String(row.oid),
    mid: row.mid === null ? null : String(row.mid),
    uname: text(row.user_uname),
    face_url: scalar(row.user_face_url),
    content: text(row.content),
    emotes,
    pictures,
    like: scalar(row.like),
    ctime: row.ctime ? Math.trunc(epoch(optionalTime(row.ctime)!)) : null,
    reply_count: scalar(row.reply_count),
    top: Boolean(flags & CommentFlag.TOP),
    up_like: Boolean(flags & CommentFlag.UP_LIKE),
    up_reply: Boolean(flags & CommentFlag.UP_REPLY),
    first_seen_at: fromDbTime(text(row.first_seen_at)),
    last_seen_at: fromDbTime(text(row.last_seen_at)),
  };
}
