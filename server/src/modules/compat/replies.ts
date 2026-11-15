import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SqlRow } from '../../infrastructure/database/database.js';
import { scalar } from '../../infrastructure/database/codec.js';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { integer, object, optionalObject, parseJson, text, type JsonObject } from '../../shared/json.js';
import { epoch, optionalTime } from '../../shared/time.js';
import { rawReply } from '../comments/records.js';
import type { CompatRepository } from './repository.js';

const DEFAULT_PAGE: JsonObject = {
  cursor: { session_id: '', mode_text: '', support_mode: [2, 3] },
  top: { admin: null, upper: null, vote: null },
  effects: { preloading: '' },
  assist: 0,
  blacklist: 0,
  vote: 0,
  config: { showtopic: 1, show_up_flag: true, read_only: false },
  upper: {},
  control: {
    input_disable: false,
    root_input_text: '',
    child_input_text: '',
    giveup_input_text: '',
    screenshot_icon_state: 1,
    upload_picture_icon_state: 1,
    answer_guide_text: '',
    answer_guide_icon_url: '',
    answer_guide_ios_url: '',
    answer_guide_android_url: '',
    bg_text: '',
    empty_page: null,
    show_type: 1,
    show_text: '',
    web_selection: false,
    disable_jump_emote: false,
    enable_charged: false,
    enable_cm_biz_helper: false,
    preload_resources: null,
  },
  note: 1,
  callbacks: null,
};

/** 从新到旧寻找含主楼页的快照；跳过无效 JSON 和纯子楼批次，文件及解压错误仍上抛。 */
export async function latestSnapshotPage(storage: Storage, bvid: string): Promise<JsonObject | null> {
  const directory = join(storage.videoDir(bvid), 'comments');
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }

  for (const name of names
    .filter((name) => name.endsWith('.json.zst'))
    .sort()
    .reverse()) {
    const raw = await storage.readZstd(join(directory, name));
    let value;
    try {
      value = parseJson(raw.toString('utf8'));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) continue;
      throw error;
    }
    const pages = value && typeof value === 'object' && !Array.isArray(value) ? value.pages : undefined;
    if (Array.isArray(pages) && pages[0] && typeof pages[0] === 'object' && !Array.isArray(pages[0])) return pages[0];
  }
  return null;
}

/** 本地游标绑定排序模式，切换热门/时间排序后不能沿用另一模式的偏移。 */
export function parsePagination(raw: string | undefined, mode: 2 | 3): bigint {
  if (!raw) return 0n;

  const value = parseJson(raw),
    offset = value && typeof value === 'object' && !Array.isArray(value) ? value.offset : null;
  if (!offset) return 0n;

  const match = new RegExp(`^nas:${mode}:(\\d+)$`).exec(text(offset));
  if (!match) throw new RangeError('invalid offset');
  return integer(match[1]);
}

/** 优先保留原始 B 站字段，缺失原文时从索引补形状；子回复统一由本地查询挂接。 */
async function replyJson(row: SqlRow, replies: JsonObject[] | null = null): Promise<JsonObject> {
  let body = await rawReply(row);
  if (!Object.keys(body).length) {
    const ids = {
      rpid: integer(row.rpid),
      oid: integer(row.oid),
      mid: integer(row.mid || 0),
      root: integer(row.root),
      parent: integer(row.parent),
      dialog: integer(row.dialog),
    };
    const flags = Number(row.flags);
    body = {
      ...ids,
      ...Object.fromEntries(Object.entries(ids).map(([key, value]) => [`${key}_str`, String(value)])),
      type: scalar(row.type),
      count: scalar(row.reply_count),
      rcount: scalar(row.reply_count),
      state: 0,
      attr: 0,
      action: 0,
      like: scalar(row.like),
      ctime: row.ctime ? Math.trunc(epoch(optionalTime(row.ctime)!)) : 0,
      content: { message: text(row.content), members: [], emote: {}, jump_url: {} },
      member: { mid: String(ids.mid), uname: text(row.user_uname), avatar: text(row.user_face_url) },
      up_action: { like: Boolean(flags & 2), reply: Boolean(flags & 4) },
    };
  }
  return { ...body, replies };
}

// 复用快照中的页面控制字段，但主楼和置顶列表必须重新取本地索引，不能沿用旧分页内容。
function pageFields(snapshot: JsonObject | null, video: SqlRow): JsonObject {
  const page = {
    ...structuredClone(DEFAULT_PAGE),
    ...Object.fromEntries(Object.entries(snapshot ?? {}).filter(([key]) => !['replies', 'top_replies'].includes(key))),
  };
  if (video.owner_mid) page.upper = { ...optionalObject(page.upper), mid: integer(video.owner_mid) };
  return page;
}

/** 从本地评论重建兼容分页、置顶和子楼预览，不向远端补发查询。 */
export class CompatReplies {
  constructor(
    private readonly repository: CompatRepository,
    private readonly storage: Storage,
  ) {}

  private async withPreviews(aid: bigint, rows: SqlRow[]): Promise<JsonObject[]> {
    const previews = new Map<bigint, JsonObject[]>();
    for (const row of this.repository.previews(
      aid,
      rows.map((row) => integer(row.rpid)),
    )) {
      const root = integer(row.root),
        entries = previews.get(root) ?? [];
      entries.push(await replyJson(row));
      previews.set(root, entries);
    }
    return Promise.all(rows.map((row) => replyJson(row, previews.get(integer(row.rpid)) ?? null)));
  }

  async main(video: SqlRow, mode: 2 | 3, offset: bigint): Promise<JsonObject> {
    const aid = integer(video.aid),
      limit = 20,
      { rows, pinned, stored } = this.repository.mainComments(aid, mode === 3 ? 'hot' : 'time', offset, limit);
    const data = pageFields(await latestSnapshotPage(this.storage, text(video.bvid)), video),
      more = rows.length > limit;

    const pagination: JsonObject = {};
    if (more) pagination.next_offset = `nas:${mode}:${offset + 20n}`;
    if (offset) pagination.prev_offset = `nas:${mode}:${offset > 20n ? offset - 20n : 0n}`;
    const page = offset / 20n + 1n;

    data.cursor = {
      ...object(data.cursor),
      is_begin: offset === 0n,
      prev: page - 1n,
      next: more ? page + 1n : page,
      is_end: !more,
      pagination_reply: pagination,
      mode,
      all_count: video.comment_total === null ? stored : scalar(video.comment_total),
      name: mode === 3 ? '热门评论' : '最新评论',
    };

    data.replies = await this.withPreviews(aid, rows.slice(0, limit));
    data.top_replies = await this.withPreviews(aid, pinned);
    return data;
  }

  async nested(video: SqlRow, root: bigint, pn: number, ps: number): Promise<JsonObject | null> {
    const stored = this.repository.nestedComments(integer(video.aid), root, pn, ps);
    if (!stored) return null;

    const page = pageFields(await latestSnapshotPage(this.storage, text(video.bvid)), video);
    return {
      config: page.config!,
      control: page.control!,
      page: { num: pn, size: ps, count: stored.count },
      replies: await Promise.all(stored.rows.map((row) => replyJson(row))),
      root: await replyJson(stored.parent),
      show_bvid: false,
      show_text: '',
      show_type: 1,
      upper: page.upper!,
    };
  }
}
