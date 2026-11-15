import type { Database, Synchronous } from '../infrastructure/database/database.js';
import { integer, text } from '../shared/json.js';
import { dbTime, optionalTime } from '../shared/time.js';
import type { RefreshSchedule, ScheduleDecision, VideoHeat } from './schedules.js';

/** 调度决策和入队共用事务；热度批量读取，避免每个视频重复扫描收藏关系。 */
export class ScheduleRepository {
  constructor(private readonly db: Database) {}

  transaction<T>(work: () => T & Synchronous<T>): T {
    return this.db.write<T>(work);
  }

  due(now: string, limit: number): RefreshSchedule[] {
    return this.db
      .all('SELECT * FROM refresh_schedule WHERE next_run_at<=? ORDER BY next_run_at LIMIT ?', [dbTime(now), limit])
      .map((row) => ({
        target_type: text(row.target_type),
        target_id: text(row.target_id),
        next_run_at: optionalTime(row.next_run_at)!,
        interval_policy: text(row.interval_policy),
        last_ok_at: optionalTime(row.last_ok_at),
      }));
  }

  heat(aids: readonly bigint[]): Map<bigint, VideoHeat> {
    if (!aids.length) return new Map();

    return new Map(
      this.db
        .all(
          `SELECT v.aid,v.pubdate,v.remote_status,f.fav_time FROM video v LEFT JOIN (
      SELECT resource_id,max(fav_time) AS fav_time FROM favorite_item WHERE resource_type=2 AND resource_id IN (${aids.map(() => '?').join(',')}) GROUP BY resource_id
      ) f ON f.resource_id=v.aid WHERE v.aid IN (${aids.map(() => '?').join(',')})`,
          [...aids, ...aids],
        )
        .map((row) => [
          integer(row.aid),
          {
            pubdate: optionalTime(row.pubdate),
            fav_time: optionalTime(row.fav_time),
            remote_status: text(row.remote_status),
          },
        ]),
    );
  }

  advance(schedule: RefreshSchedule, decision: ScheduleDecision): void {
    const key = [schedule.target_type, schedule.target_id];
    if (decision.next_run_at === null)
      this.db.run('DELETE FROM refresh_schedule WHERE target_type=? AND target_id=?', key);
    else
      this.db.run('UPDATE refresh_schedule SET next_run_at=?,interval_policy=? WHERE target_type=? AND target_id=?', [
        dbTime(decision.next_run_at),
        decision.policy,
        ...key,
      ]);
  }

  /** 业务抓取成功后显式标记；仅推进调度时间不能算作首次抓取完成。 */
  markRefreshed(target: string, aid: bigint, now: string): void {
    this.db.run('UPDATE refresh_schedule SET last_ok_at=? WHERE target_type=? AND target_id=?', [
      dbTime(now),
      target,
      String(aid),
    ]);
  }
}
