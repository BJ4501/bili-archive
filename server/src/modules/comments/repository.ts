import type { Database, SqlRow } from '../../infrastructure/database/database.js';
import { integer, text } from '../../shared/json.js';
import { dbTime } from '../../shared/time.js';
import type { PreparedComment } from './records.js';

export type CommentSort = 'hot' | 'time';
export const commentOrder = (sort: CommentSort, alias = 'c'): string =>
  `${alias}.${sort === 'hot' ? '"like"' : 'ctime'} DESC,${alias}.rpid DESC`;
export const COMMENT_COLUMNS = 'c.*,u.uname AS user_uname,u.face_url AS user_face_url';

/** raw、互动数与标志可更新，首次内容和 first_seen_at 不被后续快照覆盖。 */
export class CommentsRepository {
  constructor(private readonly db: Database) {}

  video(aid: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM video WHERE aid=?', [aid]);
  }

  videoByBvid(bvid: string): SqlRow | undefined {
    return this.db.get('SELECT * FROM video WHERE bvid=?', [bvid]);
  }

  /** 评论、用户资料和抓取状态一起提交；行结构及 patch 列名只能由内部构造。 */
  store(items: PreparedComment[], now: string, aid?: bigint, patch: SqlRow = {}): { seen: number; new: number } {
    return this.db.write(() => {
      let added = 0;
      // 每批限制行数，控制多行 INSERT 的绑定参数规模，但仍共用同一事务。
      for (let start = 0; start < items.length; start += 500) {
        const rows = items.slice(start, start + 500).map((item) => item.row),
          ids = rows.map((row) => integer(row.rpid));
        added +=
          rows.length -
          this.db.all(`SELECT rpid FROM comment WHERE rpid IN (${ids.map(() => '?').join(',')})`, ids).length;
        const columns = Object.keys(rows[0]!);
        this.db.run(
          `INSERT INTO comment (${columns.map((column) => `"${column}"`).join(',')}) VALUES ${rows.map(() => `(${columns.map(() => '?').join(',')})`).join(',')}
          ON CONFLICT(rpid) DO UPDATE SET "like"=excluded."like",reply_count=excluded.reply_count,flags=excluded.flags,
          last_seen_at=excluded.last_seen_at,raw_json_zst=excluded.raw_json_zst`,
          rows.flatMap((row) => columns.map((key) => row[key] ?? null)),
        );
      }

      const users = new Map(
        items
          .filter((item) => /^\d+$/.test(text(item.member.mid || '')))
          .map((item) => [integer(item.member.mid), item.member]),
      );
      for (const [mid, member] of users)
        this.db.run(
          `INSERT INTO bili_user(mid,uname,face_url,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(mid) DO UPDATE SET uname=CASE WHEN excluded.uname<>'' THEN excluded.uname ELSE uname END,
          face_path=CASE WHEN excluded.face_url IS NOT NULL AND face_url IS NOT excluded.face_url THEN NULL ELSE face_path END,
          face_url=coalesce(excluded.face_url,face_url),updated_at=excluded.updated_at
        WHERE (excluded.uname<>'' AND uname IS NOT excluded.uname) OR (excluded.face_url IS NOT NULL AND face_url IS NOT excluded.face_url)`,
          [mid, text(member.uname), text(member.avatar) || null, dbTime(now)],
        );

      const keys = Object.keys(patch);
      if (aid !== undefined && keys.length)
        this.db.run(`UPDATE video SET ${keys.map((key) => `"${key}"=?`).join(',')} WHERE aid=?`, [
          ...keys.map((key) => patch[key] ?? null),
          aid,
        ]);
      return { seen: items.length, new: added };
    });
  }

  /** 子楼补抓只选回复量最高的 50 个主楼，返回列表由续跑游标冻结。 */
  nestedRoots(aid: bigint): bigint[] {
    return this.db
      .all(
        'SELECT rpid FROM comment WHERE type=1 AND oid=? AND root=0 AND reply_count>0 ORDER BY reply_count DESC,rpid DESC LIMIT 50',
        [aid],
      )
      .map((row) => integer(row.rpid));
  }

  /** 热门排序将置顶排在前面，多读一条判断是否还有下一页；stored 只统计本地主楼。 */
  topLevel(aid: bigint, sort: CommentSort, offset: bigint, limit: number): { rows: SqlRow[]; stored: bigint } {
    const where = 'c.type=1 AND c.oid=? AND c.root=0';
    return {
      rows: this.db.all(
        `SELECT ${COMMENT_COLUMNS} FROM comment c LEFT JOIN bili_user u ON u.mid=c.mid WHERE ${where}
        ORDER BY ${sort === 'hot' ? '(c.flags & 1) DESC,' : ''}${commentOrder(sort)} LIMIT ? OFFSET ?`,
        [aid, limit + 1, offset],
      ),
      stored: integer(this.db.get(`SELECT count(*) AS count FROM comment c WHERE ${where}`, [aid])!.count),
    };
  }
}
