import { scalar } from '../../infrastructure/database/codec.js';
import type { Database, SqlRow, Synchronous } from '../../infrastructure/database/database.js';
import type { SpaceTarget, SpaceVideo } from '../../integrations/bilibili/space.js';
import { integer, number, type JsonObject } from '../../shared/json.js';
import { apiTime, dbTime } from '../../shared/time.js';

/** 布尔字段和 since 的 null 视为不改，quality_policy 的 null 清空独立策略并恢复继承。 */
export type SubscriptionPatch = {
  monitored?: boolean | null;
  since?: string | null;
  quality_policy?: string | null;
  full_comment_mode?: boolean | null;
};

export interface NewSubscription extends SpaceTarget {
  title: string;
  monitored: boolean;
  since: string;
  quality_policy: string | null;
  full_comment_mode: boolean;
  created_at: string;
}

/** 订阅配置和已发现视频的写模型；删除订阅只移除关系，不删除视频归档。 */
export class SubscriptionsRepository {
  constructor(private readonly db: Database) {}

  transaction<T>(work: () => T & Synchronous<T>): T {
    return this.db.write<T>(work);
  }

  get(id: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM subscription WHERE id=?', [id]);
  }

  find({ kind, mid, remote_id }: SpaceTarget): SqlRow | undefined {
    return this.db.get('SELECT * FROM subscription WHERE kind=? AND mid=? AND remote_id=?', [kind, mid, remote_id]);
  }

  listed(): SqlRow[] {
    return this.db.all('SELECT * FROM subscription ORDER BY created_at DESC,id DESC');
  }

  monitored(): SqlRow[] {
    return this.db.all('SELECT * FROM subscription WHERE monitored=1');
  }

  describe(row: SqlRow): JsonObject {
    return {
      id: scalar(row.id),
      kind: scalar(row.kind),
      mid: scalar(row.mid),
      remote_id: scalar(row.remote_id),
      title: scalar(row.title),
      monitored: Boolean(row.monitored),
      since: apiTime(row.since),
      quality_policy: scalar(row.quality_policy),
      full_comment_mode: Boolean(row.full_comment_mode),
      item_count: scalar(row.item_count),
      last_synced_at: apiTime(row.last_synced_at),
      created_at: apiTime(row.created_at),
      items: number(
        this.db.get('SELECT count(*) AS count FROM subscription_item WHERE subscription_id=?', [row.id!])?.count,
      ),
    };
  }

  create(value: NewSubscription): SqlRow {
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO subscription (kind,mid,remote_id,title,monitored,since,quality_policy,full_comment_mode,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        value.kind,
        value.mid,
        value.remote_id,
        value.title,
        Number(value.monitored),
        dbTime(value.since),
        value.quality_policy,
        Number(value.full_comment_mode),
        dbTime(value.created_at),
      ],
    );
    return this.get(integer(lastInsertRowid))!;
  }

  patch(id: bigint, changes: SubscriptionPatch): SqlRow {
    for (const key of ['monitored', 'full_comment_mode', 'quality_policy'] as const) {
      const value = changes[key];
      if (value === undefined || (key !== 'quality_policy' && value === null)) continue;
      this.db.run(`UPDATE subscription SET ${key}=? WHERE id=?`, [
        typeof value === 'boolean' ? Number(value) : value,
        id,
      ]);
    }
    return this.get(id)!;
  }

  /** 起始时间变化后清空同步水位，下一轮重新扫描到新的起点。 */
  moveSince(id: bigint, since: string): void {
    this.db.run('UPDATE subscription SET since=?,last_synced_at=NULL,last_full_synced_at=NULL WHERE id=?', [
      dbTime(since),
      id,
    ]);
  }

  finish(id: bigint, result: { title: string | null; item_count: number; now: string; full: boolean }): void {
    this.db.run(
      `UPDATE subscription SET title=coalesce(?,title),item_count=?,last_synced_at=?,
      last_full_synced_at=coalesce(?,last_full_synced_at) WHERE id=?`,
      [result.title, result.item_count, dbTime(result.now), result.full ? dbTime(result.now) : null, id],
    );
  }

  known(id: bigint): Set<bigint> {
    return new Set(
      this.db.all('SELECT aid FROM subscription_item WHERE subscription_id=?', [id]).map((row) => integer(row.aid)),
    );
  }

  putItem(id: bigint, video: SpaceVideo, now: string): void {
    this.db.run(
      `INSERT INTO subscription_item (subscription_id,aid,pubdate,first_seen_at) VALUES (?,?,?,?)
      ON CONFLICT(subscription_id,aid) DO NOTHING`,
      [id, video.aid, video.pubdate ? dbTime(video.pubdate) : null, dbTime(now)],
    );
  }

  /** 同时取消尚未领取的同步任务；运行中的任务在落库时发现订阅已删除。 */
  remove(id: bigint): void {
    this.db.run("UPDATE job SET status='cancelled' WHERE type='subscription_sync' AND target=? AND status='queued'", [
      String(id),
    ]);
    this.db.run('DELETE FROM subscription WHERE id=?', [id]);
  }
}
