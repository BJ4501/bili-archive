import { jsonColumn, scalar } from '../../infrastructure/database/codec.js';
import type { Database, SqlRow, SqlValue } from '../../infrastructure/database/database.js';
import { array, number, optionalObject, text, type JsonObject } from '../../shared/json.js';
import { dbTime, optionalTime } from '../../shared/time.js';
import type { VideoFilter } from './types.js';

const modelTime = (value: unknown): string | null => optionalTime(value)?.replace('+00:00', 'Z') ?? null;
const STAT_FIELDS = ['view', 'like', 'coin', 'fav', 'danmaku', 'reply'] as const;

function stat(row: SqlRow, model: boolean): JsonObject {
  return {
    ...Object.fromEntries(STAT_FIELDS.map((key) => [key, scalar(row[key])])),
    captured_at: model ? modelTime(row.captured_at) : optionalTime(row.captured_at),
  };
}

function track(row: SqlRow): JsonObject {
  return {
    id: scalar(row.id),
    kind: scalar(row.kind),
    qn: scalar(row.bili_id),
    codecid: scalar(row.codecid),
    codecs: scalar(row.codecs),
    bandwidth: scalar(row.bandwidth),
    width: scalar(row.width),
    height: scalar(row.height),
    frame_rate: scalar(row.frame_rate),
    size: scalar(row.size),
    is_primary: Boolean(row.is_primary),
    created_at: modelTime(row.created_at),
  };
}

/** 视频库只读模型保持列表的最新 revision 规则、FTS 短词回退及原有 JSON 字段。 */
export class CatalogRepository {
  constructor(private readonly db: Database) {}

  video(bvid: string): SqlRow | undefined {
    return this.db.get('SELECT * FROM video WHERE bvid=?', [bvid]);
  }

  byAid(aid: bigint): SqlRow | undefined {
    return this.db.get('SELECT * FROM video WHERE aid=?', [aid]);
  }

  list(filter: VideoFilter = {}): JsonObject {
    const values: SqlValue[] = [],
      where: string[] = [];
    const folder = filter.folder === undefined ? '' : 'AND media_id=?';
    if (filter.folder !== undefined) {
      values.push(filter.folder);
      where.push('f.aid IS NOT NULL');
    }

    // 订阅条件放在 CTE 之后绑定，与 WHERE 中占位符顺序一致。
    if (filter.subscription !== undefined) {
      where.push('EXISTS (SELECT 1 FROM subscription_item s WHERE s.aid=v.aid AND s.subscription_id=?)');
      values.push(filter.subscription);
    }

    const cte = `WITH latest AS (SELECT aid,max(id) AS rid FROM video_revision GROUP BY aid),
      fav AS (SELECT resource_id AS aid,max(fav_time) AS fav_time FROM favorite_item
        WHERE resource_type=2 AND unfavorited_at IS NULL ${folder} GROUP BY resource_id)`;
    for (const [column, value, operator] of [
      ['v.owner_mid', filter.up, '='],
      ['v.duration', filter.dur_min, '>='],
      ['v.duration', filter.dur_max, '<='],
      ['f.fav_time', filter.fav_from === undefined ? undefined : dbTime(filter.fav_from), '>='],
      ['f.fav_time', filter.fav_to === undefined ? undefined : dbTime(filter.fav_to), '<='],
    ] as const)
      if (value !== undefined) {
        where.push(`${column}${operator}?`);
        values.push(value);
      }

    for (const [column, selected] of [
      ['v.remote_status', filter.remote_status],
      ['v.archive_status', filter.archive_status],
    ] as const) {
      if (selected?.length) {
        where.push(`${column} IN (${selected.map(() => '?').join(',')})`);
        values.push(...selected);
      }
    }

    if (filter.qn !== undefined) {
      where.push(
        "EXISTS (SELECT 1 FROM media_track t JOIN page p ON p.cid=t.cid WHERE p.aid=v.aid AND t.kind='video' AND t.bili_id=?)",
      );
      values.push(filter.qn);
    }
    if (filter.codec) {
      const code = ({ avc: 7, hevc: 12, av1: 13 } as Record<string, number>)[filter.codec.toLowerCase()];
      where.push(`EXISTS (SELECT 1 FROM media_track t JOIN page p ON p.cid=t.cid WHERE p.aid=v.aid AND t.kind='video'
        AND ${code === undefined ? 't.codecs LIKE ?' : 't.codecid=?'})`);
      values.push(code ?? `${filter.codec}%`);
    }

    const q = filter.q?.trim();
    if (q) {
      // trigram 至少需要三个码点；短词沿用旧列表的 LIKE 查询行为。
      if (Array.from(q).length >= 3) {
        where.push('v.aid IN (SELECT rowid FROM video_fts WHERE video_fts MATCH ?)');
        values.push(`"${q.replaceAll('"', '""')}"`);
      } else {
        where.push('(r.title LIKE ? OR r."desc" LIKE ? OR CAST(r.tags_json AS TEXT) LIKE ? OR u.uname LIKE ?)');
        values.push(...Array<SqlValue>(4).fill(`%${q}%`));
      }
    }

    const base = `FROM video v LEFT JOIN latest l ON l.aid=v.aid LEFT JOIN video_revision r ON r.id=l.rid
      LEFT JOIN bili_user u ON u.mid=v.owner_mid LEFT JOIN fav f ON f.aid=v.aid ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const total = number(this.db.get(`${cte} SELECT count(*) AS count ${base}`, values)?.count);
    const page = filter.page ?? 1,
      pageSize = filter.page_size ?? 30;
    // 排序列从固定映射取值，方向也由枚举选择，不将用户输入直接拼成 SQL。
    // 订阅视频没有收藏时间，按发现时间参与默认排序，避免新归档内容排到末尾。
    const archivedAt = 'coalesce(f.fav_time,(SELECT max(first_seen_at) FROM subscription_item WHERE aid=v.aid))';
    const sort = { fav_time: archivedAt, pubdate: 'v.pubdate', view: 'latest_view', duration: 'v.duration' }[
      filter.sort ?? 'fav_time'
    ];
    const rows = this.db.all(
      `${cte} SELECT v.*,r.title,r.cover_path,u.uname,f.fav_time,
      (SELECT "view" FROM stat_snapshot WHERE aid=v.aid ORDER BY captured_at DESC LIMIT 1) AS latest_view,
      (SELECT count(*) FROM page WHERE aid=v.aid AND removed_at IS NULL) AS pages ${base}
      ORDER BY ${sort} ${filter.order === 'asc' ? 'ASC' : 'DESC'} NULLS LAST,v.aid DESC LIMIT ? OFFSET ?`,
      [...values, pageSize, (page - 1) * pageSize],
    );

    return {
      total,
      page,
      page_size: pageSize,
      items: rows.map((row) => ({
        aid: String(row.aid),
        bvid: text(row.bvid),
        title: scalar(row.title),
        cover: row.cover_path ? `/media/covers/${row.bvid}` : null,
        owner: { mid: scalar(row.owner_mid), name: scalar(row.uname) },
        duration: scalar(row.duration),
        pages: scalar(row.pages),
        pubdate: modelTime(row.pubdate),
        fav_time: modelTime(row.fav_time),
        view: scalar(row.latest_view),
        remote_status: scalar(row.remote_status),
        archive_status: scalar(row.archive_status),
      })),
    };
  }

  /** 在一致读事务中组装关联记录，包含已移除分 P 与历史收藏关系，交由前端区分状态。 */
  detail(bvid: string): JsonObject | null {
    const video = this.video(bvid);
    if (!video) return null;

    return this.db.read(() => {
      const aid = video.aid!;
      const revisions = this.db.all('SELECT * FROM video_revision WHERE aid=? ORDER BY captured_at DESC,id DESC', [
        aid,
      ]);
      const latest = revisions[0];
      const owner = video.owner_mid ? this.db.get('SELECT * FROM bili_user WHERE mid=?', [video.owner_mid]) : undefined;
      const snapshot = this.db.get('SELECT * FROM stat_snapshot WHERE aid=? ORDER BY captured_at DESC LIMIT 1', [aid]);
      const pages = this.db.all('SELECT * FROM page WHERE aid=? ORDER BY page_no', [aid]);
      const tracks = this.db.all('SELECT t.* FROM media_track t JOIN page p ON p.cid=t.cid WHERE p.aid=?', [aid]);
      const folders = this.db.all(
        `SELECT f.media_id,d.title,f.fav_time,f.unfavorited_at FROM favorite_item f
        JOIN favorite_folder d ON d.media_id=f.media_id WHERE f.resource_type=2 AND f.resource_id=?`,
        [aid],
      );

      const subscriptions = this.db.all(
        `SELECT s.id,s.kind,s.title FROM subscription_item i JOIN subscription s ON s.id=i.subscription_id
        WHERE i.aid=? ORDER BY s.id`,
        [aid],
      );

      return {
        aid: String(aid),
        bvid,
        title: scalar(latest?.title),
        desc: scalar(latest?.desc),
        tags: array(jsonColumn(latest?.tags_json)),
        cover: latest?.cover_path ? `/media/covers/${bvid}` : null,
        url: `https://www.bilibili.com/video/${bvid}`,
        owner: { mid: scalar(video.owner_mid), name: scalar(owner?.uname), face_path: scalar(owner?.face_path) },
        pubdate: modelTime(video.pubdate),
        duration: scalar(video.duration),
        remote_status: scalar(video.remote_status),
        remote_status_candidate: scalar(video.remote_status_candidate),
        archive_status: scalar(video.archive_status),
        incomplete_reason: scalar(video.incomplete_reason),
        first_seen_at: modelTime(video.first_seen_at),
        last_checked_at: modelTime(video.last_checked_at),
        stat: snapshot ? stat(snapshot, true) : null,
        folders: folders.map((row) => ({
          media_id: scalar(row.media_id),
          title: scalar(row.title),
          fav_time: modelTime(row.fav_time),
          unfavorited_at: modelTime(row.unfavorited_at),
        })),
        // 仅订阅发现的视频附带该字段，其余视频保持原有响应形状。
        ...(subscriptions.length
          ? {
              subscriptions: subscriptions.map((row) => ({
                id: scalar(row.id),
                kind: scalar(row.kind),
                title: scalar(row.title),
              })),
            }
          : {}),
        revisions: revisions.map((row) => ({
          id: scalar(row.id),
          title: scalar(row.title),
          desc: scalar(row.desc),
          tags: array(jsonColumn(row.tags_json)),
          cover_path: scalar(row.cover_path),
          source: optionalObject(jsonColumn(row.raw_json)).source ?? null,
          captured_at: modelTime(row.captured_at),
        })),
        pages: pages.map((row) => ({
          cid: String(row.cid),
          page_no: scalar(row.page_no),
          part_title: scalar(row.part_title),
          duration: scalar(row.duration),
          first_seen_at: modelTime(row.first_seen_at),
          removed_at: modelTime(row.removed_at),
          media_tracks: tracks.filter((item) => item.cid === row.cid).map(track),
        })),
      };
    });
  }

  /** 起止时间均包含边界，缺失统计项原样保留为空，供图表断线显示。 */
  stats(aid: bigint, start?: string, end?: string): JsonObject[] {
    const where = ['aid=?'],
      values: SqlValue[] = [aid];
    if (start) {
      where.push('captured_at>=?');
      values.push(dbTime(start));
    }
    if (end) {
      where.push('captured_at<=?');
      values.push(dbTime(end));
    }

    return this.db
      .all(`SELECT * FROM stat_snapshot WHERE ${where.join(' AND ')} ORDER BY captured_at`, values)
      .map((row) => stat(row, true));
  }
}
