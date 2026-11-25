import type { Logger } from 'pino';
import type { SqlRow } from '../../infrastructure/database/database.js';
import { BiliApiError } from '../../integrations/bilibili/errors.js';
import {
  parseSpaceTarget,
  type SpaceApi,
  type SpacePage,
  type SpaceTarget,
  type SpaceVideo,
  type SubscriptionKind,
} from '../../integrations/bilibili/space.js';
import type { JobQueue } from '../../jobs/queue.js';
import { SUBSCRIPTION_SYNC } from '../../jobs/types.js';
import { DomainError } from '../../shared/errors.js';
import { integer, number, text, type JsonObject } from '../../shared/json.js';
import { epoch, optionalTime, type Clock } from '../../shared/time.js';
import type { AccountsService } from '../accounts/service.js';
import { moment, type LibraryService } from './service.js';
import type { SubscriptionPatch, SubscriptionsRepository } from './subscriptions-repository.js';

/** 订阅同步结果；jobs 是新增入队数，truncated 表示达到页数上限仍有未读内容。 */
export interface SubscriptionReport extends JsonObject {
  subscription_id: bigint;
  skipped: boolean;
  pages: number;
  added: bigint[];
  excluded: bigint[];
  jobs: number;
  truncated: boolean;
}

export interface SubscriptionOptions {
  since?: string;
  monitored?: boolean;
  quality_policy?: string | null;
  full_comment_mode?: boolean;
}

// 单次最多读取 6000 个条目，避免远端分页异常导致任务无法结束。
const MAX_PAGES = 200,
  FULL_SCAN_EVERY = 86400;
const NOT_FOUND_CODES = [-404, -400, -403, 53016];

const targetOf = (row: SqlRow): SpaceTarget => ({
  kind: text(row.kind) as SubscriptionKind,
  mid: integer(row.mid),
  remote_id: integer(row.remote_id),
});

const publishedSince = (video: SpaceVideo, since: string): boolean =>
  video.pubdate !== null && epoch(video.pubdate) >= epoch(since);

/** 监控 UP 主投稿、合集和系列；只把发布时间不早于订阅起点的视频交给归档流程。 */
export class SubscriptionsService {
  constructor(
    private readonly repository: SubscriptionsRepository,
    private readonly library: LibraryService,
    private readonly accounts: AccountsService,
    private readonly remote: SpaceApi,
    private readonly queue: JobQueue,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  list(): JsonObject {
    return {
      logged_in: this.accounts.loggedIn,
      subscriptions: this.repository.listed().map((row) => this.repository.describe(row)),
    };
  }

  monitored(): SqlRow[] {
    return this.repository.monitored();
  }

  enqueue(id: bigint, full = false): JsonObject {
    const row = this.require(id);
    if (!row.monitored) throw new DomainError('conflict', 'subscription is disabled');

    const [job] = this.queue.enqueue({
      type: 'subscription_sync',
      target: String(id),
      priority: 0,
      sort_key: SUBSCRIPTION_SYNC,
      payload: { subscription_id: id, ...(full ? { full: true } : {}) },
    });
    return { id: job.id, status: job.status, priority: job.priority };
  }

  /** 起始时间缺省为当前时刻，即只保存添加之后发布的视频；抓取在后台任务中进行。 */
  async add(input: string, options: SubscriptionOptions = {}): Promise<JsonObject> {
    const target = parseSpaceTarget(input);
    if (!target) throw new DomainError('invalid', '无法识别的链接，请填写 UID、UP 主空间、合集或系列链接');
    const duplicate = () => {
      if (this.repository.find(target)) throw new DomainError('conflict', '该订阅已存在');
    };
    duplicate();

    const since = moment(options.since) ?? this.clock.now(),
      title = await this.title(target);
    const row = this.repository.transaction(() => {
      duplicate();
      return this.repository.create({
        ...target,
        title,
        since,
        monitored: options.monitored ?? true,
        quality_policy: options.quality_policy ?? null,
        full_comment_mode: options.full_comment_mode ?? false,
        created_at: this.clock.now(),
      });
    });
    const result = this.repository.describe(row);
    if (row.monitored) result.job = this.enqueue(integer(row.id));
    return result;
  }

  /** 修改配置不删除归档；开启监控或提前起点时补排同步。 */
  patch(id: bigint, changes: SubscriptionPatch): JsonObject {
    const current = this.require(id),
      since = moment(changes.since ?? undefined);
    const moved = since !== undefined && epoch(since) !== epoch(optionalTime(current.since)!);
    const started = Boolean(changes.monitored) && !current.monitored;
    const row = this.repository.transaction(() => {
      if (moved) this.repository.moveSince(id, since);
      return this.repository.patch(id, changes);
    });

    const result = this.repository.describe(row);
    if (row.monitored && (started || moved)) result.job = this.enqueue(id);
    if (changes.full_comment_mode || (started && row.full_comment_mode)) {
      result.full_comment_jobs = this.repository.transaction(() =>
        this.library
          .pendingComments(undefined, undefined, id)
          .reduce((count, request) => count + Number(this.queue.enqueue(request)[1]), 0),
      );
    }
    return result;
  }

  remove(id: bigint): JsonObject {
    this.require(id);
    this.repository.transaction(() => this.repository.remove(id));
    return { id: String(id), deleted: true };
  }

  /** 网络请求全部在写事务外完成，扫描结果最后一次性落库，中途失败不推进同步水位。 */
  async sync(
    id: bigint,
    full = false,
    heartbeat?: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<SubscriptionReport> {
    const row = this.require(id);
    const report: SubscriptionReport = {
      subscription_id: id,
      skipped: !row.monitored,
      pages: 0,
      added: [],
      excluded: [],
      jobs: 0,
      truncated: false,
    };
    if (report.skipped) return report;

    const target = targetOf(row),
      since = optionalTime(row.since)!,
      known = this.repository.known(id);
    // 投稿按时间倒序，可在遇到已知条目时停止；合集和系列的新条目可能出现在任意位置。
    const ordered = target.kind === 'uploader',
      incremental = ordered && row.last_synced_at !== null;

    const first = await this.remote.page(target, 1, signal);
    report.pages = 1;
    const lastFull = optionalTime(row.last_full_synced_at);
    report.skipped =
      !ordered &&
      !full &&
      lastFull !== null &&
      epoch(this.clock.now()) - epoch(lastFull) < FULL_SCAN_EVERY &&
      number(row.item_count) === first.total &&
      first.videos.every((video) => !publishedSince(video, since) || known.has(video.aid));

    const scanned = new Map<bigint, SpaceVideo>();
    const collect = (page: SpacePage) => {
      for (const video of page.videos) scanned.set(video.aid, video);
    };
    collect(first);
    for (let page = first; !report.skipped && page.has_more;) {
      if (ordered && page.videos.some((video) => !publishedSince(video, since))) break;
      if (incremental && page.videos.some((video) => known.has(video.aid))) break;
      if (report.pages >= MAX_PAGES) {
        report.truncated = true;
        this.logger.warn({ subscription: String(id), pages: report.pages }, 'subscription scan truncated');
        break;
      }
      await heartbeat?.();
      page = await this.remote.page(target, report.pages + 1, signal);
      report.pages++;
      collect(page);
    }

    return this.repository.transaction(() => {
      const current = this.require(id),
        now = this.clock.now(),
        existing = this.repository.known(id),
        // 扫描期间起点可能被修改，按最新值过滤，早于起点的视频一律不保存。
        currentSince = optionalTime(current.since)!;
      for (const video of scanned.values()) {
        if (existing.has(video.aid) || !publishedSince(video, currentSince)) continue;
        this.repository.putItem(id, video, now);
        const tracked = this.library.trackSource(
          {
            aid: video.aid,
            bvid: video.bvid,
            owner_mid: video.owner_mid,
            duration: video.duration,
            time: video.pubdate,
            invalid: false,
            media: {
              title: video.title,
              intro: video.desc,
              cover: video.cover,
              duration: video.duration,
              pubtime: Math.floor(epoch(video.pubdate!)),
              upper: { mid: video.owner_mid },
            },
          },
          true,
        );
        report.added.push(video.aid);
        if (tracked.excluded) report.excluded.push(video.aid);
        report.jobs += tracked.jobs;
      }

      if (epoch(currentSince) === epoch(since))
        this.repository.finish(id, {
          title: first.title,
          item_count: first.total,
          now,
          full: !ordered && !report.skipped,
        });
      return report;
    });
  }

  private require(id: bigint): SqlRow {
    const row = this.repository.get(id);
    if (!row) throw new DomainError('not_found', 'unknown subscription');
    return row;
  }

  // 添加时读取一次远端信息，同时确认目标存在且列表确实属于链接中的 UP 主。
  private async title(target: SpaceTarget): Promise<string> {
    const missing = () => new DomainError('not_found', '找不到该 UP 主、合集或系列');
    try {
      let title: string | null;
      if (target.kind === 'uploader') title = await this.remote.uploaderName(target.mid);
      else if (target.kind === 'season') title = (await this.remote.page(target, 1)).title;
      else {
        const info = await this.remote.seriesInfo(target.remote_id);
        if (info.mid !== target.mid) throw missing();
        title = info.title;
      }
      if (!title) throw missing();
      return title;
    } catch (error) {
      if (error instanceof BiliApiError && NOT_FOUND_CODES.includes(error.code)) throw missing();
      throw error;
    }
  }
}
