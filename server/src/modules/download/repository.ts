import { jsonColumn } from '../../infrastructure/database/codec.js';
import type { Database, SqlRow } from '../../infrastructure/database/database.js';
import type { TrackKind } from '../../integrations/bilibili/streams.js';
import { nextQualityProbe } from '../../jobs/policy.js';
import { integer, number, optionalObject, text, type JsonObject } from '../../shared/json.js';
import { dbTime, optionalTime } from '../../shared/time.js';

/** 下载使用的分 P 身份与预期时长，cid 保留为 64 位标识符。 */
export interface PageRef {
  aid: bigint;
  bvid: string;
  cid: bigint;
  page_no: number;
  duration: number | null;
}

/** 已校验并落盘的轨道描述；path 是归档相对路径，main 只影响同类轨道的主标记。 */
export interface NewTrack {
  kind: TrackKind;
  bili_id: number;
  codecid: number;
  codecs: string | null;
  bandwidth: number | null;
  width: number | null;
  height: number | null;
  frame_rate: string | null;
  init_range: string | null;
  index_range: string | null;
  path: string;
  size: number;
  main: boolean;
  source: 'dash' | 'durl';
  description: JsonObject;
}

/** 轨道版本只追加；升级主轨道、归档完整度和质量探测都在短事务中更新。 */
export class DownloadRepository {
  constructor(private readonly db: Database) {}

  load(aid: bigint) {
    const video = this.db.get('SELECT * FROM video WHERE aid=?', [aid]);
    if (!video) return null;

    const pages: PageRef[] = this.db
      .all('SELECT * FROM page WHERE aid=? AND removed_at IS NULL ORDER BY page_no', [aid])
      .map((row) => ({
        aid,
        bvid: text(video.bvid),
        cid: integer(row.cid),
        page_no: number(row.page_no),
        duration: row.duration === null ? null : number(row.duration),
      }));

    const revision = this.db.get(
      'SELECT raw_json FROM video_revision WHERE aid=? ORDER BY captured_at DESC,id DESC LIMIT 1',
      [aid],
    );
    const raw = optionalObject(jsonColumn(revision?.raw_json));
    const interactive = raw.source === 'view' && Boolean(optionalObject(optionalObject(raw.data).rights).is_stein_gate);
    const policies = this.db
      .all(
        `SELECT f.quality_policy FROM favorite_folder f JOIN favorite_item i ON i.media_id=f.media_id
      WHERE i.resource_type=2 AND i.resource_id=? AND i.unfavorited_at IS NULL
      UNION ALL SELECT s.quality_policy FROM subscription s JOIN subscription_item i ON i.subscription_id=s.id
      WHERE i.aid=?`,
        [aid, aid],
      )
      .map((row) => (row.quality_policy === null ? null : text(row.quality_policy)));
    return { video, pages, interactive, policies };
  }

  page(cid: bigint): { page: SqlRow; video: SqlRow | undefined } | null {
    const page = this.db.get('SELECT * FROM page WHERE cid=?', [cid]);
    return page ? { page, video: this.db.get('SELECT * FROM video WHERE aid=?', [page.aid!]) } : null;
  }

  tracks(cid: bigint): SqlRow[] {
    return this.db.all('SELECT * FROM media_track WHERE cid=?', [cid]);
  }

  track(id: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM media_track WHERE id=?', [id]);
  }

  primaryQuality(cid: bigint): number | null {
    const row = this.db.get(
      "SELECT bili_id FROM media_track WHERE cid=? AND kind='video' AND is_primary=1 ORDER BY bili_id DESC LIMIT 1",
      [cid],
    );
    return row ? number(row.bili_id) : null;
  }

  /** 按文件路径幂等登记，切换主标记时保留旧轨道；返回值只计新增记录。 */
  commit(cid: bigint, tracks: NewTrack[], now: string): number {
    return this.db.write(() => {
      let added = 0;
      for (const track of tracks) {
        if (track.main)
          this.db.run('UPDATE media_track SET is_primary=0 WHERE cid=? AND kind=? AND path!=?', [
            cid,
            track.kind,
            track.path,
          ]);
        const existing = this.db.get('SELECT id,is_primary FROM media_track WHERE path=?', [track.path]);
        if (existing) {
          this.db.run('UPDATE media_track SET is_primary=? WHERE id=?', [
            Number(Boolean(existing.is_primary) || track.main),
            existing.id!,
          ]);
          continue;
        }

        this.db.run(
          `INSERT INTO media_track (cid,kind,bili_id,codecid,codecs,bandwidth,width,height,frame_rate,init_range,index_range,path,size,created_at,is_primary)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            cid,
            track.kind,
            track.bili_id,
            track.codecid,
            track.codecs,
            track.bandwidth,
            track.width,
            track.height,
            track.frame_rate,
            track.init_range,
            track.index_range,
            track.path,
            track.size,
            dbTime(now),
            Number(track.main),
          ],
        );
        added++;
      }
      return added;
    });
  }

  /** 分 P 全部有轨道仍可能因互动视频等原因保持 partial，探测调度与状态一起提交。 */
  finish(aid: bigint, reason: string | null, complete: boolean, probe: boolean, now: string): void {
    this.db.write(() => {
      const video = this.db.get('SELECT * FROM video WHERE aid=?', [aid]);
      if (!video) return;

      this.db.run('UPDATE video SET incomplete_reason=?,archive_status=? WHERE aid=?', [
        reason,
        complete ? (reason ? 'partial' : 'complete') : video.archive_status!,
        aid,
      ]);

      const pubdate = optionalTime(video.pubdate),
        next = probe && pubdate ? nextQualityProbe(pubdate, now) : null;
      if (next)
        this.db.run(
          `INSERT INTO refresh_schedule (target_type,target_id,next_run_at,interval_policy) VALUES ('quality',?,?,'default')
        ON CONFLICT(target_type,target_id) DO UPDATE SET next_run_at=excluded.next_run_at`,
          [String(aid), dbTime(next)],
        );
    });
  }

  latestCover(bvid: string): string | null {
    const row = this.db.get(
      `SELECT r.cover_path FROM video_revision r JOIN video v ON v.aid=r.aid WHERE v.bvid=? ORDER BY r.id DESC LIMIT 1`,
      [bvid],
    );
    return row?.cover_path ? text(row.cover_path) : null;
  }
}
