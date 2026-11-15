import type { Database, SqlRow, SqlValue } from '../../infrastructure/database/database.js';
import { scalar } from '../../infrastructure/database/codec.js';
import { integer, number, text, type JsonObject } from '../../shared/json.js';
import { dbTime, epoch, optionalTime } from '../../shared/time.js';
import type { DanmakuRecord, DanmakuSource } from './records.js';

/** 有效分 P 的抓取目标；分 P 时长为空或为零时，duration 回退到视频时长。 */
export interface PageTarget {
  aid: bigint;
  bvid: string;
  cid: bigint;
  duration: number | null;
}

/** 弹幕索引及历史回填进度，按全局 dmid 去重，原始分片由服务层先行归档。 */
export class DanmakuRepository {
  constructor(private readonly db: Database) {}

  /** 仅选当前分 P；空 cids 与未指定等价，history 模式额外排除已回填完成的分 P。 */
  targets(aid: bigint, cids?: readonly bigint[], history = false): SqlRow[] {
    const filter = cids?.length ? ` AND p.cid IN (${cids.map(() => '?').join(',')})` : '';
    return this.db.all(
      `SELECT p.*,v.bvid,v.pubdate,v.first_seen_at AS video_first_seen_at,coalesce(nullif(p.duration,0),v.duration) AS target_duration
      FROM page p JOIN video v ON v.aid=p.aid WHERE p.aid=? AND p.removed_at IS NULL ${history ? 'AND p.history_done_at IS NULL' : ''}${filter}
      ORDER BY p.page_no`,
      [aid, ...(cids?.length ? cids : [])],
    );
  }

  pageTargets(aid: bigint, cids?: readonly bigint[]): PageTarget[] {
    return this.targets(aid, cids).map((row) => ({
      aid,
      bvid: text(row.bvid),
      cid: integer(row.cid),
      duration: row.target_duration === null ? null : number(row.target_duration),
    }));
  }

  merge(cid: bigint, records: DanmakuRecord[], source: DanmakuSource, now: string): number {
    return this.db.write(() => this.upsert(cid, records, source, now));
  }

  /** dmid 全局去重，重复观察只更新 last_seen_at，不能覆盖首次捕获内容或来源。 */
  private upsert(cid: bigint, records: DanmakuRecord[], source: DanmakuSource, now: string): number {
    const unique = [...new Map(records.map((record) => [record.dmid, record])).values()],
      at = dbTime(now);
    let added = 0;
    // 分批限制绑定参数数量，避免大窗口一次生成过大的 INSERT。
    for (let start = 0; start < unique.length; start += 500) {
      const chunk = unique.slice(start, start + 500),
        ids = chunk.map((record) => record.dmid);
      added +=
        ids.length -
        this.db.all(`SELECT dmid FROM danmaku WHERE dmid IN (${ids.map(() => '?').join(',')})`, ids).length;
      this.db.run(
        `INSERT INTO danmaku (dmid,cid,progress_ms,mode,fontsize,color,ctime,mid_hash,content,pool,weight,attr,source,first_seen_at,last_seen_at)
        VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}
        ON CONFLICT(dmid) DO UPDATE SET last_seen_at=excluded.last_seen_at`,
        chunk.flatMap((record) => [
          record.dmid,
          cid,
          record.progress_ms,
          record.mode,
          record.fontsize,
          record.color,
          record.ctime ? dbTime(record.ctime) : null,
          record.mid_hash,
          record.content,
          record.pool,
          record.weight,
          record.attr,
          source,
          at,
          at,
        ]),
      );
    }

    return added;
  }

  /** 当日弹幕与日期游标一起提交，写入失败时不能先跳过尚未入库的一天。 */
  history(cid: bigint, day: string, records: DanmakuRecord[], now: string): number {
    return this.db.write(() => {
      const added = this.upsert(cid, records, 'history', now);
      this.progress(cid, day, false, now);
      return added;
    });
  }

  progress(cid: bigint, day: string, finished: boolean, now: string): void {
    this.db.run(`UPDATE page SET history_backfill_to=?${finished ? ',history_done_at=?' : ''} WHERE cid=?`, [
      day,
      ...(finished ? [dbTime(now)] : []),
      cid,
    ]);
  }

  pageAid(cid: bigint): bigint | null {
    const row = this.db.get('SELECT aid FROM page WHERE cid=?', [cid]);
    return row ? integer(row.aid) : null;
  }

  /** 边界以毫秒计且左闭右开，相同播放时间按 dmid 稳定排序。 */
  window(cid: bigint, from?: number, to?: number): SqlRow[] {
    const where = ['cid=?'],
      args: SqlValue[] = [cid];
    if (from !== undefined) {
      where.push('progress_ms>=?');
      args.push(from);
    }
    if (to !== undefined) {
      where.push('progress_ms<?');
      args.push(to);
    }

    return this.db.all(`SELECT * FROM danmaku WHERE ${where.join(' AND ')} ORDER BY progress_ms,dmid`, args);
  }
}

export function danmakuJson(row: SqlRow): JsonObject {
  return {
    dmid: String(row.dmid),
    ...Object.fromEntries(
      ['progress_ms', 'mode', 'fontsize', 'color', 'mid_hash', 'content', 'pool', 'weight', 'attr'].map((key) => [
        key,
        scalar(row[key]),
      ]),
    ),
    ctime: row.ctime ? Math.trunc(epoch(optionalTime(row.ctime)!)) : null,
  };
}
