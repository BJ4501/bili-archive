import type { Database, SqlRow, SqlValue, Synchronous } from '../../infrastructure/database/database.js';
import { jsonColumn, scalar } from '../../infrastructure/database/codec.js';
import { baseTime, refreshInterval } from '../../jobs/policy.js';
import {
  array,
  integer,
  number,
  optionalObject,
  stringifyJson,
  type JsonObject,
  type JsonPrimitive,
} from '../../shared/json.js';
import { addSeconds, apiTime, dbTime, epoch, optionalTime } from '../../shared/time.js';
import { fingerprint, storedSnapshot, type Observation, type Snapshot } from './snapshot.js';
import type { RemoteStatus } from './types.js';

/** 视频归档的写模型，保留版本与失效分 P；跨表变更由调用方用 transaction 包裹。 */
export class LibraryRepository {
  constructor(private readonly db: Database) {}

  transaction<T>(work: () => T & Synchronous<T>): T {
    return this.db.write<T>(work);
  }

  video(aid: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM video WHERE aid=?', [aid]);
  }

  /** 只有已归档过轨道且仍有未归档的当前分 P 才算新增分 P，不把全新视频算作更新。 */
  hasNewPages(aid: bigint): boolean {
    return Boolean(
      this.db.get(
        `SELECT EXISTS(SELECT 1 FROM media_track t JOIN page p ON p.cid=t.cid WHERE p.aid=?) AND
      EXISTS(SELECT 1 FROM page p WHERE p.aid=? AND p.removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_track t WHERE t.cid=p.cid)) AS missing`,
        [aid, aid],
      )!.missing,
    );
  }

  ensureVideo(
    aid: bigint,
    bvid: string,
    now: string,
    owner: bigint | null = null,
    duration: number | null = null,
  ): SqlRow {
    this.db.run(
      `INSERT INTO video (aid,bvid,owner_mid,duration,remote_status,remote_status_hits,archive_status,first_seen_at)
      VALUES (?,?,?,?,'normal',0,'pending',?) ON CONFLICT(aid) DO NOTHING`,
      [aid, bvid, owner, duration, dbTime(now)],
    );
    return this.video(aid)!;
  }

  /** 字段名只接受内部构造的列名；参数绑定仅保护值，不能用于校验动态列名。 */
  patchVideo(aid: bigint, values: Record<string, JsonPrimitive>): void {
    const entries = Object.entries(values);
    this.db.run(`UPDATE video SET ${entries.map(([name]) => `${name}=?`).join(',')} WHERE aid=?`, [
      ...entries.map(([, value]) => (typeof value === 'boolean' ? Number(value) : value)),
      aid,
    ]);
  }

  latest(aid: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM video_revision WHERE aid=? ORDER BY captured_at DESC,id DESC LIMIT 1', [aid]);
  }

  /** 收藏摘要只补首次快照，不能用较少的字段覆盖任何已有 revision。 */
  needsRevision(aid: bigint, snapshot: Snapshot): boolean {
    const latest = this.latest(aid);
    return (
      !latest ||
      (snapshot.source !== 'fav_list' &&
        fingerprint(
          storedSnapshot(optionalObject(jsonColumn(latest.raw_json)), array(jsonColumn(latest.tags_json))),
        ) !== fingerprint(snapshot))
    );
  }

  /** 在调用方事务中更新分 P、统计和用户信息，只有指纹变化才新增元数据版本。 */
  saveSnapshot(
    aid: bigint,
    value: Snapshot,
    now: string,
  ): { revision_id: bigint; new_revision: boolean; cids: bigint[] } {
    const video = this.video(aid)!;
    const fields: Record<string, JsonPrimitive> = {};
    // 详情可更新已知字段，收藏摘要仅填补缺失值。
    for (const [key, next] of [
      ['owner_mid', value.owner_mid],
      ['pubdate', value.pubdate ? dbTime(value.pubdate) : null],
      ['duration', value.duration],
    ] as const) {
      if (next !== null && (value.source === 'view' || video[key] === null)) fields[key] = next;
    }
    if (Object.keys(fields).length) this.patchVideo(aid, fields);

    const cids: bigint[] = [];
    if (value.source === 'view') {
      const previous = this.pages(aid);
      for (const page of value.pages) {
        const cid = integer(page.cid);
        cids.push(cid);
        const values: SqlValue[] = [
          number(page.page) || cids.length,
          String(page.part ?? ''),
          page.duration === null || page.duration === undefined ? null : number(page.duration),
        ];
        if (previous.some((row) => row.cid === cid))
          this.db.run('UPDATE page SET page_no=?,part_title=?,duration=?,removed_at=NULL WHERE cid=?', [
            ...values,
            cid,
          ]);
        else
          this.db.run('INSERT INTO page (page_no,part_title,duration,cid,aid,first_seen_at) VALUES (?,?,?,?,?,?)', [
            ...values,
            cid,
            aid,
            dbTime(now),
          ]);
      }
      // 远端移除的分 P 只打标记，旧轨道和 cid 仍保留供历史版本回放。
      for (const page of previous)
        if (!cids.includes(integer(page.cid)) && page.removed_at === null)
          this.db.run('UPDATE page SET removed_at=? WHERE cid=?', [dbTime(now), page.cid!]);

      // 每次详情抓取都记录统计，无需等待元数据指纹变化。
      const stats = optionalObject(value.raw.stat);
      this.db.run(
        `INSERT INTO stat_snapshot (aid,captured_at,"view","like",coin,fav,danmaku,reply) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(aid,captured_at) DO UPDATE SET "view"=excluded."view","like"=excluded."like",coin=excluded.coin,
        fav=excluded.fav,danmaku=excluded.danmaku,reply=excluded.reply`,
        [
          aid,
          dbTime(now),
          ...['view', 'like', 'coin', 'favorite', 'danmaku', 'reply'].map((name) =>
            stats[name] == null ? null : integer(stats[name]),
          ),
        ],
      );
    }

    if (value.owner_mid !== null) {
      this.db.run(
        `INSERT INTO bili_user (mid,uname,face_url,updated_at) VALUES (?,?,?,?) ON CONFLICT(mid) DO UPDATE SET
        uname=CASE WHEN excluded.uname!='' THEN excluded.uname ELSE uname END,
        face_path=CASE WHEN excluded.face_url IS NOT NULL AND excluded.face_url IS NOT face_url THEN NULL ELSE face_path END,
        face_url=coalesce(excluded.face_url,face_url),updated_at=excluded.updated_at`,
        [value.owner_mid, value.owner_name, value.owner_face || null, dbTime(now)],
      );
    }

    const latest = this.latest(aid),
      revise = this.needsRevision(aid, value);
    let id = latest ? integer(latest.id) : 0n;
    if (revise) {
      const old = latest
        ? storedSnapshot(optionalObject(jsonColumn(latest.raw_json)), array(jsonColumn(latest.tags_json)))
        : null;
      id = integer(
        this.db.run(
          `INSERT INTO video_revision (aid,title,"desc",cover_path,tags_json,raw_json,captured_at) VALUES (?,?,?,?,?,?,?)`,
          [
            aid,
            value.title,
            value.desc,
            old?.pic === value.pic ? latest!.cover_path! : null,
            stringifyJson(value.tags),
            stringifyJson({ source: value.source, data: value.raw }),
            dbTime(now),
          ],
        ).lastInsertRowid,
      );
    }

    return { revision_id: id, new_revision: revise, cids };
  }

  pages(aid: bigint): SqlRow[] {
    return this.db.all('SELECT * FROM page WHERE aid=? ORDER BY page_no', [aid]);
  }

  page(cid: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM page WHERE cid=?', [cid]);
  }

  user(mid: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM bili_user WHERE mid=?', [mid]);
  }

  cover(id: bigint, path: string): void {
    this.db.run('UPDATE video_revision SET cover_path=? WHERE id=?', [path, id]);
  }

  /** 仅为仍相同的远端头像地址回写缓存，避免迟到下载覆盖已经更新的头像。 */
  avatar(mid: bigint, url: string, path: string): void {
    this.db.run('UPDATE bili_user SET face_path=? WHERE mid=? AND face_url=?', [path, mid, url]);
  }

  latestFavorite(aid: bigint): string | null {
    return optionalTime(
      this.db.get('SELECT max(fav_time) AS value FROM favorite_item WHERE resource_type=2 AND resource_id=?', [aid])
        ?.value,
    );
  }

  /** 合并远端观察与本地轨道判断归档状态，并补齐后续抓取调度。 */
  touchMetadata(aid: bigint, observation: Observation, now: string, fetched: boolean): void {
    const video = this.video(aid)!;
    const tracks = number(
      this.db.get('SELECT count(*) AS value FROM media_track t JOIN page p ON p.cid=t.cid WHERE p.aid=?', [aid])?.value,
    );
    let archive = video.archive_status;
    if (observation.confirmed && ['deleted', 'invisible'].includes(observation.status) && !tracks)
      archive = 'unsalvageable';
    else if (archive === 'pending' || archive === 'unsalvageable')
      archive = this.latest(aid) || tracks ? 'partial' : 'pending';
    this.patchVideo(aid, { archive_status: String(archive) });

    const row = this.db.get("SELECT * FROM refresh_schedule WHERE target_type='meta' AND target_id=?", [String(aid)]);
    const reference = baseTime(optionalTime(video.pubdate), this.latestFavorite(aid)) ?? now;
    const next = row
      ? optionalTime(row.next_run_at)!
      : addSeconds(
          now,
          refreshInterval('meta', Math.max(0, epoch(now) - epoch(reference)), String(video.remote_status)) ?? 3600,
        );
    // 待确认状态最迟一小时后复查，不能继续等待原先可能很长的刷新间隔。
    const due = !observation.confirmed && epoch(next) > epoch(now) + 3600 ? addSeconds(now, 3600) : next;
    this.db.run(
      `INSERT INTO refresh_schedule (target_type,target_id,next_run_at,interval_policy,last_ok_at) VALUES ('meta',?,?,'default',?)
      ON CONFLICT(target_type,target_id) DO UPDATE SET next_run_at=excluded.next_run_at,last_ok_at=excluded.last_ok_at`,
      [String(aid), dbTime(due), dbTime(now)],
    );

    if (fetched && observation.status === 'normal')
      for (const target of ['danmaku', 'comment'])
        this.db.run(
          `INSERT INTO refresh_schedule (target_type,target_id,next_run_at,interval_policy) VALUES (?,?,?,'default')
        ON CONFLICT(target_type,target_id) DO NOTHING`,
          [target, String(aid), dbTime(now)],
        );
  }

  excluded(aid: bigint): boolean {
    return Boolean(this.db.get('SELECT 1 FROM sync_exclusion WHERE aid=?', [aid]));
  }

  exclusions(q: string | undefined, page: number, size: number): JsonObject {
    const where = q ? 'WHERE lower(bvid) LIKE lower(?) OR lower(title) LIKE lower(?)' : '';
    const args = q ? [`%${q}%`, `%${q}%`] : [];
    return {
      total: number(this.db.get(`SELECT count(*) AS count FROM sync_exclusion ${where}`, args)?.count),
      page,
      page_size: size,
      items: this.db
        .all(`SELECT * FROM sync_exclusion ${where} ORDER BY created_at DESC,aid DESC LIMIT ? OFFSET ?`, [
          ...args,
          size,
          (page - 1) * size,
        ])
        .map((row) => ({
          aid: String(row.aid),
          bvid: scalar(row.bvid),
          title: scalar(row.title),
          reason: scalar(row.reason),
          created_at: apiTime(row.created_at),
        })),
    };
  }

  /** monitored 表示仍在监控中的收藏夹或订阅内；排序时间优先取收藏时间，其次发布时间。 */
  unexclude(aid: bigint): { bvid: string; monitored: boolean; fav_time: string | null } | null {
    const row = this.db.get('SELECT * FROM sync_exclusion WHERE aid=?', [aid]);
    if (!row) return null;

    this.db.run('DELETE FROM sync_exclusion WHERE aid=?', [aid]);
    const favorite = this.db.get(
      `SELECT count(*) AS count,max(i.fav_time) AS fav_time FROM favorite_item i
      JOIN favorite_folder f ON f.media_id=i.media_id WHERE f.monitored=1 AND i.resource_type=2 AND i.resource_id=? AND i.unfavorited_at IS NULL`,
      [aid],
    )!;
    const subscribed = this.db.get(
      `SELECT count(*) AS count,max(i.pubdate) AS pubdate FROM subscription_item i
      JOIN subscription s ON s.id=i.subscription_id WHERE s.monitored=1 AND i.aid=?`,
      [aid],
    )!;
    return {
      bvid: String(row.bvid),
      monitored: Boolean(favorite.count) || Boolean(subscribed.count),
      fav_time: optionalTime(favorite.fav_time) ?? optionalTime(subscribed.pubdate),
    };
  }

  /** 先记录手动排除并标记任务取消，再清除归档索引；文件是否删除由服务层决定。 */
  remove(aid: bigint, now: string): number {
    const video = this.video(aid)!;
    this.db.run(
      `INSERT INTO sync_exclusion (aid,bvid,title,reason,created_at) VALUES (?,?,?,'manual',?)
      ON CONFLICT(aid) DO UPDATE SET bvid=excluded.bvid,title=excluded.title,reason='manual'`,
      [aid, video.bvid!, this.latest(aid)?.title ?? null, dbTime(now)],
    );

    const cancelled = this.db.run(
      `UPDATE job SET status='cancelled',lease_owner=NULL,lease_expires_at=NULL
      WHERE target=? AND type NOT IN ('folder_sync','subscription_sync') AND status IN ('queued','running')`,
      [String(aid)],
    ).changes;

    for (const table of ['danmaku', 'media_track'])
      this.db.run(`DELETE FROM ${table} WHERE cid IN (SELECT cid FROM page WHERE aid=?)`, [aid]);
    for (const table of ['page', 'video_revision', 'stat_snapshot'])
      this.db.run(`DELETE FROM ${table} WHERE aid=?`, [aid]);
    this.db.run('DELETE FROM comment WHERE type=1 AND oid=?', [aid]);
    this.db.run('DELETE FROM refresh_schedule WHERE target_id=?', [String(aid)]);
    this.db.run('DELETE FROM video WHERE aid=?', [aid]);
    return number(cancelled);
  }

  /** afterFullFetch 要求先有一次普通弹幕抓取成功记录，避免历史回填抢在首次抓取前。 */
  pendingHistory(aids?: readonly bigint[], afterFullFetch = false): SqlRow[] {
    const where = [
      'v.aid NOT IN (SELECT aid FROM sync_exclusion)',
      'EXISTS (SELECT 1 FROM page p WHERE p.aid=v.aid AND p.removed_at IS NULL AND p.history_done_at IS NULL)',
    ];
    if (aids) where.push(aids.length ? `v.aid IN (${aids.map(() => '?').join(',')})` : '0');
    if (afterFullFetch)
      where.push(
        "EXISTS (SELECT 1 FROM refresh_schedule s WHERE s.target_type='danmaku' AND s.target_id=CAST(v.aid AS TEXT) AND s.last_ok_at IS NOT NULL)",
      );

    return this.db.all(
      `SELECT v.aid,v.bvid,(SELECT max(fav_time) FROM favorite_item WHERE resource_type=2 AND resource_id=v.aid) AS fav_time
      FROM video v WHERE ${where.join(' AND ')} ORDER BY fav_time DESC NULLS LAST,v.aid`,
      aids ? [...aids] : [],
    );
  }

  /** 只从监控中且启用全量评论的收藏夹或订阅里选择尚未全量抓取的正常视频。 */
  pendingComments(mediaId?: bigint, aids?: readonly bigint[], subscriptionId?: bigint): SqlRow[] {
    const args: SqlValue[] = [];
    // 指定某个收藏夹时排除订阅分支，反之亦然。
    const favorites = ['f.monitored=1', 'f.full_comment_mode=1', 'i.resource_type=2', 'i.unfavorited_at IS NULL'];
    if (subscriptionId !== undefined) favorites.push('0');
    if (mediaId !== undefined) {
      favorites.push('f.media_id=?');
      args.push(mediaId);
    }
    const subscriptions = ['s.monitored=1', 's.full_comment_mode=1'];
    if (mediaId !== undefined) subscriptions.push('0');
    if (subscriptionId !== undefined) {
      subscriptions.push('s.id=?');
      args.push(subscriptionId);
    }

    const where = [
      'v.comment_full_fetched_at IS NULL',
      "v.remote_status='normal'",
      'v.aid NOT IN (SELECT aid FROM sync_exclusion)',
    ];
    if (aids) {
      where.push(aids.length ? `v.aid IN (${aids.map(() => '?').join(',')})` : '0');
      args.push(...aids);
    }

    return this.db.all(
      `WITH source AS (
        SELECT i.resource_id AS aid,i.fav_time FROM favorite_item i
        JOIN favorite_folder f ON f.media_id=i.media_id WHERE ${favorites.join(' AND ')}
        UNION ALL
        SELECT i.aid,NULL AS fav_time FROM subscription_item i
        JOIN subscription s ON s.id=i.subscription_id WHERE ${subscriptions.join(' AND ')}
      )
      SELECT v.aid,v.bvid,max(source.fav_time) AS fav_time FROM video v JOIN source ON source.aid=v.aid
      WHERE ${where.join(' AND ')} GROUP BY v.aid,v.bvid ORDER BY max(source.fav_time) DESC NULLS LAST,v.aid`,
      args,
    );
  }

  observation(aid: bigint): {
    remote_status: RemoteStatus;
    remote_status_candidate: RemoteStatus | null;
    remote_status_hits: number;
  } {
    const row = this.video(aid)!;
    return {
      remote_status: row.remote_status as RemoteStatus,
      remote_status_candidate: row.remote_status_candidate as RemoteStatus | null,
      remote_status_hits: number(row.remote_status_hits),
    };
  }
}
