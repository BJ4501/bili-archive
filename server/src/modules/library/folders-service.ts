import type { Logger } from 'pino';
import { FavoritesApi, favoriteKey, publicFolder, type FavoriteMedia } from '../../integrations/bilibili/favorites.js';
import { BiliApiError, BiliError } from '../../integrations/bilibili/errors.js';
import { FOLDER_SYNC } from '../../jobs/types.js';
import type { JobQueue } from '../../jobs/queue.js';
import { DomainError } from '../../shared/errors.js';
import { integer, number, type JsonObject } from '../../shared/json.js';
import { optionalTime, type Clock } from '../../shared/time.js';
import { ALT_MODE_NOTICE, type AccountsService } from '../accounts/service.js';
import type { FoldersRepository, FolderPatch } from './folders-repository.js';
import type { LibraryService } from './service.js';

/** 收藏关系同步结果；jobs 是新增入队数，不表示对应视频已归档完成。 */
export interface SyncReport extends JsonObject {
  media_id: bigint;
  skipped: boolean;
  pages: number;
  reconciled: boolean;
  added: bigint[];
  readded: bigint[];
  removed: bigint[];
  moved: bigint[];
  invalid: bigint[];
  excluded: bigint[];
  other_types: number;
  jobs: number;
}

/** 增量扫描至少两页；计数不一致或全量同步时用 ID 列表校准，移除只打标记。 */
export class FoldersService {
  constructor(
    private readonly repository: FoldersRepository,
    private readonly library: LibraryService,
    private readonly accounts: AccountsService,
    private readonly remote: FavoritesApi,
    private readonly queue: JobQueue,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  /** 远端列表失败时保留本地配置并附告警，不能将请求失败当成收藏夹已消失。 */
  async list(remote = true): Promise<JsonObject> {
    const account = this.accounts.current(),
      notices: string[] = account.mode === 'alt' ? [ALT_MODE_NOTICE] : [];
    let listed: Set<bigint> | null = null;
    if (remote) {
      try {
        const mid = account.mode === 'main' ? account.mid : account.target_mid;
        const infos =
          mid === null
            ? []
            : (await this.remote.created(mid)).filter((info) => account.mode === 'main' || publicFolder(info));
        listed = new Set(infos.map((info) => info.media_id));
        this.repository.transaction(() => {
          for (const info of infos) this.repository.upsert(info);
        });
      } catch (error) {
        if (!(error instanceof BiliError)) throw error;
        this.logger.warn({ error: error.message }, 'listing folders failed');
        notices.push(`无法获取收藏夹列表：${error.message}`);
      }
    }

    return {
      mode: account.mode,
      mid: account.mid,
      target_mid: account.target_mid,
      notices,
      folders: this.repository
        .listed()
        .map((row) => this.repository.describe(row, listed === null ? null : listed.has(integer(row.media_id)))),
    };
  }

  enqueue(id: bigint, full = false): JsonObject {
    const folder = this.repository.get(id);
    if (!folder) throw new DomainError('not_found', 'unknown folder');
    if (!folder.monitored) throw new DomainError('conflict', 'folder synchronization is disabled');

    const [job] = this.queue.enqueue({
      type: 'folder_sync',
      target: String(id),
      priority: 0,
      sort_key: FOLDER_SYNC,
      payload: { media_id: id, ...(full ? { full: true } : {}) },
    });
    return { id: job.id, status: job.status, priority: job.priority };
  }

  /** 仅主号可加入自身私密收藏夹；启用监控后排入全量同步，不在请求内完成抓取。 */
  async add(id: bigint, monitored = false): Promise<JsonObject> {
    const account = this.accounts.current();
    let info;
    try {
      info = await this.remote.info(id);
    } catch (error) {
      if (error instanceof BiliApiError && [-404, -403, 11010].includes(error.code))
        throw new DomainError('not_found', 'folder not found or private');
      throw error;
    }

    if (!(account.mode === 'main' && info.owner_mid === account.mid) && !publicFolder(info))
      throw new DomainError('forbidden', ALT_MODE_NOTICE);

    const row = this.repository.transaction(() => {
      this.repository.upsert(info);
      return this.repository.patch(id, { monitored });
    });
    const result = this.repository.describe(row);
    result.items = 0;
    if (monitored) result.job = this.enqueue(id, true);
    return result;
  }

  /** 配置修改不删除归档，开启监控或全量评论模式时可同时补排任务。 */
  patch(id: bigint, changes: FolderPatch): JsonObject {
    const current = this.repository.get(id);
    if (!current) throw new DomainError('not_found', 'unknown folder');

    const started = changes.monitored && !current.monitored;
    const row = this.repository.transaction(() => this.repository.patch(id, changes)),
      result = this.repository.describe(row);
    if (started) result.job = this.enqueue(id, true);
    if (changes.full_comment_mode || (started && row.full_comment_mode)) {
      result.full_comment_jobs = this.repository.transaction(() =>
        this.library.pendingComments(id).reduce((count, request) => count + Number(this.queue.enqueue(request)[1]), 0),
      );
    }
    return result;
  }

  monitored() {
    return this.repository.monitored();
  }

  /** full 校准完整成员关系，并非强制拉完所有媒体详情页；分页请求都在写事务外执行。 */
  async sync(id: bigint, full = false, heartbeat?: () => Promise<void>, signal?: AbortSignal): Promise<SyncReport> {
    const folder = this.repository.get(id);
    if (!folder) throw new DomainError('not_found', 'unknown folder');

    const report: SyncReport = {
      media_id: id,
      skipped: !folder.monitored,
      pages: 0,
      reconciled: false,
      added: [],
      readded: [],
      removed: [],
      moved: [],
      invalid: [],
      excluded: [],
      other_types: 0,
      jobs: 0,
    };
    if (report.skipped) return report;

    const active = this.repository.items(id).filter((row) => row.unfavorited_at === null);
    const known = new Set(active.map((row) => `${row.resource_type}:${row.resource_id}`));
    const info = await this.remote.info(id, signal);
    if (
      !full &&
      folder.last_synced_at &&
      number(folder.media_count) === info.media_count &&
      optionalTime(folder.mtime) === info.mtime
    ) {
      report.skipped = true;
      this.repository.transaction(() => this.repository.finish(info, this.clock.now()));
      return report;
    }

    const scanned = new Map<string, FavoriteMedia>();
    let complete = false;
    for (let page = 1; ; page++) {
      const result = await this.remote.page(id, page, signal);
      report.pages = page;
      for (const media of result.medias) if (!scanned.has(favoriteKey(media))) scanned.set(favoriteKey(media), media);
      if (!result.has_more || !result.medias.length) {
        complete = true;
        break;
      }
      if (page >= 2 && result.medias.some((media) => known.has(favoriteKey(media)))) break;
      await heartbeat?.();
    }

    // 扫描未到末页时，不能仅凭本轮未出现就删除旧成员；必要时用完整 ID 列表校准。
    let listing = complete ? new Set(scanned.keys()) : null;
    if (!listing && (full || new Set([...known, ...scanned.keys()]).size !== info.media_count)) {
      const ids = await this.remote.ids(id, signal);
      listing = new Set(ids.map(favoriteKey));
      for (const media of ids) if (!scanned.has(favoriteKey(media))) scanned.set(favoriteKey(media), media);
      report.reconciled = true;
    }

    return this.repository.transaction(() => {
      if (!this.repository.get(id)) throw new DomainError('not_found', 'unknown folder');

      const now = this.clock.now(),
        existing = new Map(this.repository.items(id).map((row) => [`${row.resource_type}:${row.resource_id}`, row]));
      this.repository.finish(info, now);
      for (const [key, media] of scanned) {
        const previous = existing.get(key),
          fresh = !previous || previous.unfavorited_at !== null;
        this.repository.putItem(id, media);
        if (media.resource_type !== 2) {
          // 非视频资源仍计入收藏关系，避免用纯视频数量与远端总数比较。
          report.other_types += Number(fresh);
          continue;
        }
        if (fresh) (previous ? report.readded : report.added).push(media.resource_id);
        const tracked = this.library.trackFavorite(media, fresh);
        if (tracked.excluded) report.excluded.push(media.resource_id);
        if (tracked.invalid) report.invalid.push(media.resource_id);
        report.jobs += tracked.jobs;
      }

      if (listing)
        for (const [key, row] of existing)
          if (row.unfavorited_at === null && !listing.has(key)) {
            const aid = integer(row.resource_id);
            report.removed.push(aid);
            if (this.repository.removeItem(id, number(row.resource_type), aid, now)) report.moved.push(aid);
          }
      return report;
    });
  }
}
