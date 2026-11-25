import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { av2bv, bv2av, isBvid } from '../../integrations/bilibili/identity.js';
import type { FavoriteMedia } from '../../integrations/bilibili/favorites.js';
import { MANUAL, NORMAL, SUSPECT, type JobRequest } from '../../jobs/types.js';
import type { JobQueue } from '../../jobs/queue.js';
import { DomainError } from '../../shared/errors.js';
import { integer, number, optionalObject, text, type JsonObject } from '../../shared/json.js';
import { epoch, optionalTime, utc, type Clock } from '../../shared/time.js';
import type { Mutex } from '../../shared/async.js';
import type { SettingsService } from '../settings/service.js';
import type { CatalogRepository } from './catalog-repository.js';
import type { LibraryRepository } from './repository.js';
import { ARCHIVE_STATUSES, REMOTE_STATUSES, type VideoFilter } from './types.js';

export const EXCLUDED_MESSAGE = '该视频已在不再同步列表，请先移出';

export function checkedBvid(bvid: string): string {
  if (!isBvid(bvid)) throw new DomainError('invalid', 'invalid bvid');
  return bvid;
}

/** 解析逗号分隔的状态筛选，未知枚举报参数错误，不静默忽略。 */
export function enumList<T extends string>(
  value: string | undefined,
  choices: readonly T[],
  name: string,
): T[] | undefined {
  if (!value) return undefined;
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (!choices.includes(part as T)) throw new DomainError('invalid', `'${part}' is not a valid ${name}`);
      return part as T;
    });
}
/** 接受 Unix 秒、日期或日期时间；未带时区时按 UTC 解释，非法值报参数错误。 */
export function moment(value: string | undefined): string | undefined {
  if (!value) return undefined;

  try {
    if (/^\d+$/.test(value)) return utc(new Date(Number(value) * 1000));
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value.replace(' ', 'T');
    return utc(/(?:Z|[+-]\d{2}:\d{2})$/.test(date) ? date : `${date}+00:00`);
  } catch {
    throw new DomainError('invalid', `bad time '${value}'`);
  }
}

/** 任一来源发现的视频；time 为收藏或发布时间，仅用于同优先级内新者优先。 */
export interface SourceVideo {
  aid: bigint;
  bvid: string | null;
  owner_mid: bigint | null;
  duration: number | null;
  time: string | null;
  invalid: boolean;
  /** 详情接口不可用时的兜底元数据，字段沿用收藏列表形状。 */
  media: JsonObject | null;
}

export type LibraryQuery = Omit<VideoFilter, 'folder' | 'subscription' | 'up' | 'remote_status' | 'archive_status'> & {
  folder?: string | number;
  subscription?: string | number;
  up?: string | number;
  remote_status?: string;
  archive_status?: string;
};

/** 视频查询、手动任务与不再同步策略；跨模块编排只访问这些公开方法。 */
export class LibraryService {
  constructor(
    private readonly repository: LibraryRepository,
    private readonly catalog: CatalogRepository,
    private readonly queue: JobQueue,
    private readonly settings: SettingsService,
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly mutation: Mutex,
    private readonly logger: Logger,
  ) {}

  list(query: LibraryQuery = {}): JsonObject {
    return this.catalog.list({
      ...query,
      folder: query.folder === undefined ? undefined : integer(query.folder),
      subscription: query.subscription === undefined ? undefined : integer(query.subscription),
      up: query.up === undefined ? undefined : integer(query.up),
      remote_status: enumList(query.remote_status, REMOTE_STATUSES, 'RemoteStatus'),
      archive_status: enumList(query.archive_status, ARCHIVE_STATUSES, 'ArchiveStatus'),
      fav_from: moment(query.fav_from),
      fav_to: moment(query.fav_to),
    });
  }

  detail(bvid: string): JsonObject {
    const result = this.catalog.detail(checkedBvid(bvid));
    if (!result) throw new DomainError('not_found', 'unknown video');
    return result;
  }

  stats(bvid: string, start?: string, end?: string): JsonObject {
    const aid = this.aid(bvid);
    return { aid: String(aid), bvid, items: this.catalog.stats(aid, moment(start), moment(end)) };
  }

  aid(bvid: string): bigint {
    const video = this.catalog.video(checkedBvid(bvid));
    if (!video) throw new DomainError('not_found', 'unknown video');
    return integer(video.aid);
  }

  video(aid: bigint) {
    return this.repository.video(aid);
  }

  pages(aid: bigint) {
    return this.repository.pages(aid);
  }

  hasNewPages(aid: bigint): boolean {
    return this.repository.hasNewPages(aid);
  }

  page(cid: bigint) {
    return this.repository.page(cid);
  }

  excluded(aid: bigint): boolean {
    return this.repository.excluded(aid);
  }

  private rejectExcluded(bvid: string): void {
    checkedBvid(bvid);
    if (this.excluded(bv2av(bvid))) throw new DomainError('conflict', EXCLUDED_MESSAGE);
  }

  /** 返回入队回执；未知视频的下载先转为抢救，回填则要求已有符合条件的视频。 */
  manual(bvid: string, operation: 'download' | 'rescue' | 'danmaku_history' | 'comment_full'): JsonObject {
    this.rejectExcluded(bvid);
    const known = this.catalog.video(bvid),
      aid = known ? integer(known.aid) : bv2av(bvid);
    let request: JobRequest;
    if (operation === 'danmaku_history') {
      if (!this.settings.runtime().history_danmaku_enabled)
        throw new DomainError('conflict', 'history danmaku is disabled');
      if (!known) throw new DomainError('not_found', 'unknown video');
      const pending = this.pendingHistory([aid]);
      if (!pending.length) throw new DomainError('conflict', 'no page awaits history backfill');
      request = { ...pending[0]!, sort_key: MANUAL };
    } else if (operation === 'comment_full') {
      if (!known) throw new DomainError('not_found', 'unknown video');
      if (known.remote_status !== 'normal') throw new DomainError('conflict', 'comments of this video are unavailable');
      request = { type: 'comment_full', target: String(aid), priority: 4, sort_key: MANUAL, payload: { aid, bvid } };
    } else {
      const download = operation === 'download' && known !== undefined;
      request = {
        type: download ? 'download' : 'rescue',
        target: String(aid),
        priority: download ? 1 : 0,
        sort_key: MANUAL,
        payload: { aid, bvid },
      };
    }

    const [job, created] = this.queue.enqueue(request);
    return {
      id: job.id,
      status: job.status,
      created,
      aid: String(aid),
      ...(operation === 'download' ? { type: job.type } : {}),
    };
  }

  /** 先提交逻辑删除，再按需清理文件；files_deleted 沿用请求开关，不保证逐文件删除成功。 */
  async remove(bvid: string, files: boolean): Promise<JsonObject> {
    return this.mutation.run(async () => {
      const aid = this.aid(bvid),
        cancelled = this.repository.transaction(() => this.repository.remove(aid, this.clock.now()));

      if (files) {
        // 旧接口不因视频目录清理失败撤回逻辑删除，失败仍保留在日志中。
        await rm(this.storage.videoDir(bvid), { recursive: true, force: true }).catch((error: unknown) =>
          this.logger.warn({ err: error, bvid }, 'video files could not be removed'),
        );
        let cached: string[];
        try {
          cached = await readdir(this.storage.coverCacheDir);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          cached = [];
        }
        for (const name of cached)
          if (name.startsWith(`${bvid}_`) && name.endsWith('.jpg'))
            await rm(join(this.storage.coverCacheDir, name), { force: true });
      }

      return { aid: String(aid), bvid, cancelled_jobs: cancelled, files_deleted: files };
    });
  }

  exclusions(q?: string, page = 1, size = 30): JsonObject {
    return this.repository.exclusions(q, page, size);
  }

  /** 解除排除与可能的抢救入队共用事务；不在监控中的收藏夹或订阅内时仅解除排除。 */
  restore(aid: bigint): JsonObject {
    return this.repository.transaction(() => {
      const result = this.repository.unexclude(aid);
      if (!result) throw new DomainError('not_found', 'not in sync exclusion list');

      const payload: JsonObject = { aid, bvid: result.bvid };
      if (result.fav_time) payload.fav_time = Math.floor(epoch(result.fav_time));
      const job = result.monitored
        ? this.queue.enqueue({
            type: 'rescue',
            target: String(aid),
            priority: 0,
            payload,
            sort_key: NORMAL - (result.fav_time ? Math.floor(epoch(result.fav_time)) : 0),
          })[0]
        : null;
      return { aid: String(aid), bvid: result.bvid, rescue_job: job?.id ?? null };
    });
  }

  pendingHistory(aids?: readonly bigint[], afterFullFetch = false): JobRequest[] {
    return this.repository.pendingHistory(aids, afterFullFetch).map((row) => ({
      type: 'danmaku_history',
      target: String(row.aid),
      priority: 4,
      sort_key: row.fav_time ? -Math.floor(epoch(optionalTime(row.fav_time)!)) : 0,
      payload: { aid: integer(row.aid), bvid: text(row.bvid) },
    }));
  }

  pendingComments(mediaId?: bigint, aids?: readonly bigint[], subscriptionId?: bigint): JobRequest[] {
    return this.repository.pendingComments(mediaId, aids, subscriptionId).map((row) => ({
      type: 'comment_full',
      target: String(row.aid),
      priority: 4,
      sort_key: row.fav_time ? -Math.floor(epoch(optionalTime(row.fav_time)!)) : 0,
      payload: { aid: integer(row.aid), bvid: text(row.bvid) },
    }));
  }

  /** 接收视频类收藏项；新增或重新收藏走抢救，失效标志只触发复查而不直接确认下线。 */
  trackFavorite(media: FavoriteMedia, fresh: boolean): { excluded: boolean; invalid: boolean; jobs: number } {
    const upper = optionalObject(media.raw.upper);
    return this.trackSource(
      {
        aid: media.resource_id,
        bvid: media.bvid,
        owner_mid: upper.mid ? integer(upper.mid) : null,
        duration: media.raw.duration == null ? null : number(media.raw.duration),
        time: media.fav_time,
        invalid: [1, 9].includes(media.attr),
        media: media.raw.title === undefined || media.raw.title === null ? null : media.raw,
      },
      fresh,
    );
  }

  /** 收藏与订阅共用的入库入口：遵守不再同步列表，未归档的新条目排入抢救。 */
  trackSource(source: SourceVideo, fresh: boolean): { excluded: boolean; invalid: boolean; jobs: number } {
    const { aid, invalid } = source;
    if (this.excluded(aid)) return { excluded: true, invalid: false, jobs: 0 };

    const now = this.clock.now();
    const video = this.repository.ensureVideo(aid, source.bvid ?? av2bv(aid), now, source.owner_mid, source.duration);

    const suspect =
      video.remote_status !== 'normal' ||
      (video.remote_status_candidate !== null && video.remote_status_candidate !== 'normal');
    const payload: JsonObject = { aid, bvid: text(video.bvid) };
    const time = source.time ? Math.floor(epoch(source.time)) : 0;
    let type: string | null = null,
      sort = SUSPECT;
    if (fresh && video.archive_status === 'pending') {
      type = 'rescue';
      sort = invalid || suspect ? SUSPECT : NORMAL;
      // 下载任务按 payload.fav_time 排序，订阅视频在此传入发布时间。
      if (source.time) payload.fav_time = time;
      if (source.media) payload.media = source.media;
    } else if (
      // 已有条目的失效提示一天内不反复触发复查，避免每轮收藏夹同步重复请求。
      invalid &&
      !suspect &&
      (!video.last_checked_at || epoch(now) - epoch(optionalTime(video.last_checked_at)!) >= 86400)
    )
      type = 'meta_refresh';

    const created = type
      ? this.queue.enqueue({ type, target: String(aid), priority: 0, payload, sort_key: sort - time })[1]
      : false;
    return { excluded: false, invalid, jobs: Number(created) };
  }
}
