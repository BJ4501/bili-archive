import type { Database, SqlRow } from '../../infrastructure/database/database.js';
import { integer } from '../../shared/json.js';

const COMMENT_COLUMNS = 'c.*,u.uname AS user_uname,u.face_url AS user_face_url';
const commentOrder = (sort: 'hot' | 'time') => `c.${sort === 'hot' ? '"like"' : 'ctime'} DESC,c.rpid DESC`;

/** 油猴可访问已移除分 P 的旧媒体；默认页面只使用当前仍生效的分 P。 */
export class Archived {
  constructor(
    readonly video: SqlRow,
    readonly pages: SqlRow[],
    readonly latest: SqlRow | null,
    readonly tracks: SqlRow[],
  ) {}

  page(cid: bigint): SqlRow | undefined {
    return this.pages.find((page) => page.cid === cid);
  }

  videoTracks(cid: bigint): SqlRow[] {
    return this.tracks.filter((track) => track.cid === cid && track.kind === 'video');
  }

  audioTracks(cid: bigint): SqlRow[] {
    return this.tracks.filter((track) => track.cid === cid && track.kind === 'audio');
  }
}

/** 兼容层只读模型，保留历史分 P，并按 B 站分页语义区分主楼、置顶和子回复。 */
export class CompatRepository {
  constructor(private readonly db: Database) {}

  archived(bvid: string): Archived | null {
    const video = this.db.get('SELECT * FROM video WHERE bvid=?', [bvid]);
    if (!video) return null;

    const aid = integer(video.aid);
    return new Archived(
      video,
      this.db.all('SELECT * FROM page WHERE aid=? ORDER BY page_no,cid', [aid]),
      this.db.get('SELECT * FROM video_revision WHERE aid=? ORDER BY captured_at DESC,id DESC LIMIT 1', [aid]) ?? null,
      this.db.all(
        'SELECT t.* FROM media_track t JOIN page p ON p.cid=t.cid WHERE p.aid=? ORDER BY t.bili_id DESC,t.codecid,t.id',
        [aid],
      ),
    );
  }

  /** 详情字段以最近一次 view 快照为底，不用收藏摘要代替完整响应。 */
  sources(archived: Archived) {
    const aid = integer(archived.video.aid);
    return {
      base: this.db.get(
        "SELECT * FROM video_revision WHERE aid=? AND json_extract(raw_json,'$.source')='view' ORDER BY captured_at DESC,id DESC LIMIT 1",
        [aid],
      ),
      owner: archived.video.owner_mid
        ? this.db.get('SELECT * FROM bili_user WHERE mid=?', [archived.video.owner_mid])
        : undefined,
      stat: this.db.get('SELECT * FROM stat_snapshot WHERE aid=? ORDER BY captured_at DESC LIMIT 1', [aid]),
    };
  }

  /** 评论接口的 oid 优先按 aid 查找，找不到时兼容传入 cid 的调用方。 */
  videoForOid(oid: bigint): SqlRow | undefined {
    return (
      this.db.get('SELECT * FROM video WHERE aid=?', [oid]) ??
      this.db.get('SELECT v.* FROM video v JOIN page p ON p.aid=v.aid WHERE p.cid=?', [oid])
    );
  }

  /** 弹幕 oid 优先按 cid 并校验可选 pid，否则按 aid 选择首个当前分 P。 */
  pageForOid(oid: bigint, pid?: bigint): SqlRow | undefined {
    const page = this.db.get('SELECT * FROM page WHERE cid=?', [oid]);
    return page
      ? pid === undefined || pid === page.aid
        ? page
        : undefined
      : this.db.get('SELECT * FROM page WHERE aid=? AND removed_at IS NULL ORDER BY page_no,cid LIMIT 1', [oid]);
  }

  pageVideo(cid: bigint): { page: SqlRow; video: SqlRow } | null {
    const page = this.db.get('SELECT * FROM page WHERE cid=?', [cid]);
    const video = page ? this.db.get('SELECT * FROM video WHERE aid=?', [page.aid!]) : undefined;
    return page && video ? { page, video } : null;
  }

  /** 每六分钟一段，先按权重截断数量，再恢复播放时间顺序；段边界左闭右开。 */
  danmaku(cid: bigint, index: number, limit: number): SqlRow[] {
    return this.db.all(
      `SELECT * FROM (SELECT * FROM danmaku WHERE cid=? AND progress_ms>=? AND progress_ms<?
      ORDER BY weight DESC,dmid DESC LIMIT ?) ORDER BY progress_ms,dmid`,
      [cid, (index - 1) * 360000, index * 360000, limit],
    );
  }

  /** 置顶仅在首页单列且不占普通分页配额，多读一条普通评论用于判断下一页。 */
  mainComments(aid: bigint, sort: 'hot' | 'time', offset: bigint, limit: number) {
    const base = `SELECT ${COMMENT_COLUMNS} FROM comment c LEFT JOIN bili_user u ON u.mid=c.mid WHERE c.type=1 AND c.oid=? AND c.root=0`;
    return {
      rows: this.db.all(`${base} AND (c.flags & 1)=0 ORDER BY ${commentOrder(sort)} LIMIT ? OFFSET ?`, [
        aid,
        limit + 1,
        offset,
      ]),
      pinned: offset === 0n ? this.db.all(`${base} AND (c.flags & 1)<>0 ORDER BY ${commentOrder('hot')}`, [aid]) : [],
      stored: integer(
        this.db.get('SELECT count(*) AS count FROM comment WHERE type=1 AND oid=? AND root=0', [aid])!.count,
      ),
    };
  }

  /** 批量为每个主楼选择最多三条热门子回复，避免逐楼查询及全量加载。 */
  previews(aid: bigint, roots: bigint[]): SqlRow[] {
    if (!roots.length) return [];

    return this.db.all(
      `WITH ranked AS (SELECT c.rpid,row_number() OVER (PARTITION BY c.root ORDER BY ${commentOrder('hot')}) AS rank
      FROM comment c WHERE c.type=1 AND c.oid=? AND c.root IN (${roots.map(() => '?').join(',')}))
      SELECT ${COMMENT_COLUMNS} FROM comment c LEFT JOIN bili_user u ON u.mid=c.mid JOIN ranked r ON r.rpid=c.rpid
      WHERE r.rank<=3 ORDER BY c.root,r.rank`,
      [aid, ...roots],
    );
  }

  nestedComments(aid: bigint, root: bigint, page: number, size: number) {
    const base = `SELECT ${COMMENT_COLUMNS} FROM comment c LEFT JOIN bili_user u ON u.mid=c.mid WHERE c.type=1 AND c.oid=?`;
    const parent = this.db.get(`${base} AND c.rpid=? AND c.root=0`, [aid, root]);
    if (!parent) return null;

    return {
      parent,
      rows: this.db.all(`${base} AND c.root=? ORDER BY c.ctime,c.rpid LIMIT ? OFFSET ?`, [
        aid,
        root,
        size,
        (page - 1) * size,
      ]),
      count: integer(
        this.db.get('SELECT count(*) AS count FROM comment WHERE type=1 AND oid=? AND root=?', [aid, root])!.count,
      ),
    };
  }
}
