import { jsonColumn } from '../../infrastructure/database/codec.js';
import type { Database, SqlRow, SqlValue, Synchronous } from '../../infrastructure/database/database.js';
import type { DashTrack } from '../../integrations/bilibili/streams.js';
import { baseTime, refreshInterval } from '../../jobs/policy.js';
import { array, integer, number, optionalObject, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { addSeconds, dbTime, epoch, optionalTime } from '../../shared/time.js';
import { snapshotTotal } from '../comments/records.js';
import { storedSnapshot, type Snapshot } from '../library/snapshot.js';
import type { RevisionFile, VideoFiles } from './archive.js';

const STATUS_RANK: Record<string, number> = { pending: 0, unsalvageable: 0, partial: 1, complete: 2 };

/** 重建只补索引，不覆盖账号、收藏、排除记录或已确认的远端状态。 */
export class RebuildRepository {
  constructor(private readonly db: Database) {}

  transaction<T>(work: () => T & Synchronous<T>): T {
    return this.db.write<T>(work);
  }

  excluded(aid: bigint): boolean {
    return Boolean(this.db.get('SELECT 1 FROM sync_exclusion WHERE aid=?', [aid]));
  }

  ensureVideo(files: VideoFiles, now: string): void {
    const first =
      [...files.revisions.map((entry) => entry.at), ...files.comments.map((entry) => entry.at)].sort()[0] ?? now;
    this.db.run(
      `INSERT INTO video(aid,bvid,remote_status,remote_status_hits,archive_status,first_seen_at) VALUES(?,?,'normal',0,'pending',?) ON CONFLICT(aid) DO NOTHING`,
      [files.aid, files.bvid, dbTime(first)],
    );
  }

  private video(aid: bigint): SqlRow {
    return this.db.get('SELECT * FROM video WHERE aid=?', [aid])!;
  }

  private patch(aid: bigint, values: Record<string, SqlValue>): void {
    const entries = Object.entries(values);
    if (!entries.length) return;

    this.db.run(`UPDATE video SET ${entries.map(([key]) => `"${key}"=?`).join(',')} WHERE aid=?`, [
      ...entries.map(([, value]) => value),
      aid,
    ]);
  }

  /** 按抓取时间幂等补版本，封面地址未变时可继承上一版本的本地封面。 */
  revisions(aid: bigint, revisions: readonly RevisionFile[]): number {
    const known = new Map(
      this.db
        .all('SELECT * FROM video_revision WHERE aid=?', [aid])
        .map((row) => [optionalTime(row.captured_at)!, row]),
    );
    let previous: SqlRow | undefined,
      added = 0;
    for (const { at, snapshot: value, cover } of revisions) {
      let row = known.get(at);
      if (!row) {
        const id = this.db.run(
          'INSERT INTO video_revision(aid,title,"desc",tags_json,raw_json,captured_at) VALUES(?,?,?,?,?,?)',
          [
            aid,
            value.title,
            value.desc,
            stringifyJson(value.tags),
            stringifyJson({ source: value.source, data: value.raw }),
            dbTime(at),
          ],
        ).lastInsertRowid;
        row = this.db.get('SELECT * FROM video_revision WHERE id=?', [id])!;
        added++;
      }

      const pic = (item: SqlRow) =>
        storedSnapshot(optionalObject(jsonColumn(item.raw_json)), array(jsonColumn(item.tags_json))).pic;
      if (cover || (previous && !row.cover_path && pic(previous) === pic(row))) {
        row.cover_path = cover ?? previous?.cover_path ?? null;
        this.db.run('UPDATE video_revision SET cover_path=? WHERE id=?', [row.cover_path, row.id!]);
      }

      if (value.source === 'view' && Object.keys(optionalObject(value.raw.stat)).length) {
        const stats = optionalObject(value.raw.stat);
        this.db.run(
          `INSERT INTO stat_snapshot(aid,captured_at,"view","like",coin,fav,danmaku,reply) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(aid,captured_at) DO UPDATE SET "view"=excluded."view","like"=excluded."like",coin=excluded.coin,fav=excluded.fav,danmaku=excluded.danmaku,reply=excluded.reply`,
          [
            aid,
            dbTime(at),
            ...['view', 'like', 'coin', 'favorite', 'danmaku', 'reply'].map((key) =>
              stats[key] == null ? null : integer(stats[key]),
            ),
          ],
        );
      }
      previous = row;
    }

    const latest = revisions.filter((entry) => entry.snapshot.source === 'view').at(-1),
      value = (latest ?? revisions.at(-1))?.snapshot;
    if (value) this.metadata(aid, value, Boolean(latest));
    return added;
  }

  private metadata(aid: bigint, value: Snapshot, view: boolean): void {
    const video = this.video(aid),
      fields: Record<string, SqlValue> = {};
    for (const [key, next] of [
      ['owner_mid', value.owner_mid],
      ['pubdate', value.pubdate ? dbTime(value.pubdate) : null],
      ['duration', value.duration],
    ] as const)
      if (next !== null && (view || video[key] === null)) fields[key] = next;
    this.patch(aid, fields);
    if (value.owner_mid !== null)
      this.db.run(
        `INSERT INTO bili_user(mid,uname,face_url,updated_at) VALUES(?,?,?,?) ON CONFLICT(mid) DO UPDATE SET
      uname=coalesce(nullif(excluded.uname,''),uname),face_url=coalesce(nullif(excluded.face_url,''),face_url),updated_at=excluded.updated_at
      WHERE (excluded.uname<>'' AND uname IS NOT excluded.uname) OR (excluded.face_url IS NOT NULL AND face_url IS NOT excluded.face_url)`,
        [value.owner_mid, value.owner_name, value.owner_face || null, dbTime()],
      );
  }

  /** 合并历次详情中的分 P，以最新详情确定是否移除；轨道清单可补回缺失的分 P 身份。 */
  pages(files: VideoFiles, now: string): number {
    const existing = new Map(
      this.db.all('SELECT * FROM page WHERE aid=?', [files.aid]).map((row) => [integer(row.cid), row]),
    );
    const seen = new Map<bigint, { data: JsonObject; at: string }>(),
      views = files.revisions.filter((entry) => entry.snapshot.source === 'view'),
      latest = views.at(-1);
    for (const item of views)
      for (const data of item.snapshot.pages)
        if (data.cid) {
          const cid = integer(data.cid);
          seen.set(cid, { data, at: seen.get(cid)?.at ?? item.at });
        }

    const active = new Set(
      latest?.snapshot.pages.filter((entry) => entry.cid).map((entry) => integer(entry.cid)) ?? [],
    );
    for (const document of files.tracks) {
      const cid = integer(document.cid);
      if (!seen.has(cid)) {
        seen.set(cid, { data: { cid, page: document.page_no ?? null, part: '' }, at: now });
        if (!latest) active.add(cid);
      }
    }

    let added = 0;
    for (const [cid, { data, at }] of seen) {
      const page = existing.get(cid),
        fields = [
          number(data.page || page?.page_no || 1),
          text(data.part || page?.part_title),
          data.duration ? number(data.duration) : (page?.duration ?? null),
          active.has(cid) ? null : (page?.removed_at ?? (latest ? dbTime(latest.at) : null)),
        ];
      if (page)
        this.db.run('UPDATE page SET page_no=?,part_title=?,duration=?,removed_at=? WHERE cid=?', [...fields, cid]);
      else {
        this.db.run(
          'INSERT INTO page(page_no,part_title,duration,removed_at,cid,aid,first_seen_at) VALUES(?,?,?,?,?,?,?)',
          [...fields, cid, files.aid, dbTime(at)],
        );
        added++;
      }
    }
    return added;
  }

  hasTrack(path: string): boolean {
    return Boolean(this.db.get('SELECT 1 FROM media_track WHERE path=?', [path]));
  }

  track(cid: bigint, track: DashTrack, path: string, size: bigint, at: string, primary: boolean): void {
    this.db.run(
      `INSERT INTO media_track(cid,kind,bili_id,codecid,codecs,bandwidth,width,height,frame_rate,init_range,index_range,path,size,created_at,is_primary)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        cid,
        track.kind,
        track.id,
        track.codecid,
        track.codecs || null,
        track.bandwidth || null,
        track.width,
        track.height,
        track.frame_rate,
        track.init_range,
        track.index_range,
        path,
        size,
        dbTime(at),
        Number(primary),
      ],
    );
  }

  /** 批次快照不足以证明全量遍历完成，不据此设置 comment_full_fetched_at。 */
  comments(aid: bigint, document: JsonObject, at: string): void {
    const video = this.video(aid),
      patch: Record<string, SqlValue> = {},
      pages = array(document.pages).map(optionalObject);
    if ('capped' in document) patch.comment_full_capped = Number(Boolean(document.capped));
    if (!video.comment_fetched_at || text(video.comment_fetched_at) <= dbTime(at)) {
      patch.comment_fetched_at = dbTime(at);
      patch.comment_partial = Number(Boolean(document.partial));
      if (pages.length) patch.comment_total = snapshotTotal(pages);
    }
    this.patch(aid, patch);
  }

  /** 只提升已恢复的归档完整度，已有刷新计划保持不变，缺失计划才补建。 */
  finish(files: VideoFiles, now: string): void {
    const video = this.video(files.aid),
      pages = this.db.all(
        `SELECT p.cid,EXISTS(SELECT 1 FROM media_track t WHERE t.cid=p.cid AND t.kind='video') AS downloaded
      FROM page p WHERE p.aid=? AND p.removed_at IS NULL`,
        [files.aid],
      );
    const complete = pages.length && pages.every((page) => page.downloaded),
      partial = files.revisions.length || pages.some((page) => page.downloaded);
    const status = complete ? (video.incomplete_reason ? 'partial' : 'complete') : partial ? 'partial' : null;
    if (status && STATUS_RANK[status]! > STATUS_RANK[text(video.archive_status)]!)
      this.patch(files.aid, { archive_status: status });

    const reference = baseTime(optionalTime(video.pubdate), null) ?? optionalTime(video.first_seen_at) ?? now;
    for (const target of ['danmaku', 'comment', 'meta']) {
      const interval = refreshInterval(
        target,
        Math.max(0, epoch(now) - epoch(reference)),
        text(video.remote_status, 'normal'),
      );
      if (interval !== null)
        this.db.run(
          `INSERT INTO refresh_schedule(target_type,target_id,next_run_at,interval_policy) VALUES(?,?,?,'default')
        ON CONFLICT(target_type,target_id) DO NOTHING`,
          [target, String(files.aid), dbTime(addSeconds(now, interval))],
        );
    }
  }

  avatar(mid: bigint, path: string): void {
    this.db.run(
      `INSERT INTO bili_user(mid,uname,face_path,updated_at) VALUES(?,'',?,?) ON CONFLICT(mid) DO UPDATE SET
      face_path=excluded.face_path,updated_at=excluded.updated_at WHERE face_path IS NOT excluded.face_path`,
      [mid, path, dbTime()],
    );
  }
}
