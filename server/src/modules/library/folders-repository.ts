import type { Database, SqlRow, Synchronous } from '../../infrastructure/database/database.js';
import type { FavoriteMedia, FolderInfo } from '../../integrations/bilibili/favorites.js';
import { scalar } from '../../infrastructure/database/codec.js';
import { number, type JsonObject } from '../../shared/json.js';
import { apiTime, dbTime } from '../../shared/time.js';

/** 布尔字段的 null 视为不改，quality_policy 和 since 的 null 分别恢复继承全局策略和全局起点。 */
export type FolderPatch = {
  monitored?: boolean | null;
  quality_policy?: string | null;
  full_comment_mode?: boolean | null;
  since?: string | null;
};

/** 收藏夹配置和资源关系写模型；取消收藏只打时间标记，不删除视频归档。 */
export class FoldersRepository {
  constructor(private readonly db: Database) {}

  transaction<T>(work: () => T & Synchronous<T>): T {
    return this.db.write<T>(work);
  }

  get(id: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM favorite_folder WHERE media_id=?', [id]);
  }

  listed(): SqlRow[] {
    return this.db.all('SELECT * FROM favorite_folder ORDER BY title');
  }

  monitored(): SqlRow[] {
    return this.db.all('SELECT * FROM favorite_folder WHERE monitored=1');
  }

  inheritingMonitored(): SqlRow[] {
    return this.db.all('SELECT * FROM favorite_folder WHERE monitored=1 AND since IS NULL');
  }

  describe(row: SqlRow, listed: boolean | null = null, effectiveSince: string | null = null): JsonObject {
    return {
      media_id: scalar(row.media_id),
      title: scalar(row.title),
      owner_mid: scalar(row.owner_mid),
      monitored: Boolean(row.monitored),
      quality_policy: scalar(row.quality_policy),
      full_comment_mode: Boolean(row.full_comment_mode),
      since: apiTime(row.since),
      effective_since: effectiveSince,
      media_count: scalar(row.media_count),
      mtime: apiTime(row.mtime),
      last_synced_at: apiTime(row.last_synced_at),
      items: number(
        this.db.get('SELECT count(*) AS count FROM favorite_item WHERE media_id=? AND unfavorited_at IS NULL', [
          row.media_id!,
        ])?.count,
      ),
      archived_items: number(
        this.db.get(
          `SELECT count(*) AS count FROM favorite_item i
          JOIN video v ON v.aid = i.resource_id
          WHERE i.media_id=? AND i.resource_type=2 AND i.unfavorited_at IS NULL`,
          [row.media_id!],
        )?.count,
      ),
      listed,
    };
  }

  /** 列表刷新只更新名称和所有者，保留上次同步的计数与 mtime，避免误判无需增量扫描。 */
  upsert(info: FolderInfo): SqlRow {
    this.db.run(
      `INSERT INTO favorite_folder (media_id,title,owner_mid,monitored,full_comment_mode,media_count,mtime)
      VALUES (?,?,?,0,0,?,?) ON CONFLICT(media_id) DO UPDATE SET title=excluded.title,owner_mid=excluded.owner_mid`,
      [info.media_id, info.title, info.owner_mid, info.media_count, info.mtime ? dbTime(info.mtime) : null],
    );
    return this.get(info.media_id)!;
  }

  patch(id: bigint, changes: FolderPatch): SqlRow {
    for (const key of ['monitored', 'full_comment_mode', 'quality_policy'] as const) {
      const value = changes[key];
      if (value === undefined || (key !== 'quality_policy' && value === null)) continue;
      this.db.run(`UPDATE favorite_folder SET ${key}=? WHERE media_id=?`, [
        typeof value === 'boolean' ? Number(value) : value,
        id,
      ]);
    }
    if (changes.since !== undefined) {
      this.db.run('UPDATE favorite_folder SET since=? WHERE media_id=?', [
        changes.since === null ? null : dbTime(changes.since),
        id,
      ]);
    }
    return this.get(id)!;
  }

  finish(info: FolderInfo, now: string, syncedSince?: string): void {
    if (syncedSince !== undefined) {
      this.db.run(
        'UPDATE favorite_folder SET title=?,owner_mid=?,media_count=?,mtime=?,last_synced_at=?,synced_since=? WHERE media_id=?',
        [
          info.title,
          info.owner_mid,
          info.media_count,
          info.mtime ? dbTime(info.mtime) : null,
          dbTime(now),
          dbTime(syncedSince),
          info.media_id,
        ],
      );
      return;
    }
    this.db.run(
      'UPDATE favorite_folder SET title=?,owner_mid=?,media_count=?,mtime=?,last_synced_at=? WHERE media_id=?',
      [
        info.title,
        info.owner_mid,
        info.media_count,
        info.mtime ? dbTime(info.mtime) : null,
        dbTime(now),
        info.media_id,
      ],
    );
  }

  items(id: bigint): SqlRow[] {
    return this.db.all('SELECT * FROM favorite_item WHERE media_id=?', [id]);
  }

  putItem(id: bigint, media: FavoriteMedia): void {
    // 部分响应不含收藏时间，缺失值不能抹去上次已知时间；重新出现时解除移除标记。
    this.db.run(
      `INSERT INTO favorite_item (media_id,resource_type,resource_id,fav_time) VALUES (?,?,?,?)
      ON CONFLICT(media_id,resource_type,resource_id) DO UPDATE SET unfavorited_at=NULL,fav_time=coalesce(excluded.fav_time,fav_time)`,
      [id, media.resource_type, media.resource_id, media.fav_time ? dbTime(media.fav_time) : null],
    );
  }

  /** 只标记取消收藏，返回是否仍存在另一收藏夹的有效关系。 */
  removeItem(id: bigint, type: number, resource: bigint, now: string): boolean {
    this.db.run('UPDATE favorite_item SET unfavorited_at=? WHERE media_id=? AND resource_type=? AND resource_id=?', [
      dbTime(now),
      id,
      type,
      resource,
    ]);
    return Boolean(
      this.db.get(
        `SELECT 1 FROM favorite_item WHERE media_id!=? AND resource_type=? AND resource_id=? AND unfavorited_at IS NULL LIMIT 1`,
        [id, type, resource],
      ),
    );
  }
}
