import { NotLoggedInError } from '../integrations/bilibili/errors.js';
import { av2bv } from '../integrations/bilibili/identity.js';
import { JobRegistry, type JobContext, type JobSpec } from '../jobs/registry.js';
import type { ScheduleRepository } from '../jobs/schedule-repository.js';
import { PermanentJobError, type JobRequest } from '../jobs/types.js';
import type { AccountsService } from '../modules/accounts/service.js';
import { FullCursor, type CommentsService } from '../modules/comments/service.js';
import type { DanmakuService } from '../modules/danmaku/service.js';
import type { DownloadService } from '../modules/download/service.js';
import type { FoldersService } from '../modules/library/folders-service.js';
import type { MetadataService, MetadataResult } from '../modules/library/metadata.js';
import type { LibraryService } from '../modules/library/service.js';
import type { SubscriptionsService } from '../modules/library/subscriptions-service.js';
import type { SettingsService } from '../modules/settings/service.js';
import { DomainError } from '../shared/errors.js';
import { array, integer, object, text } from '../shared/json.js';

interface HandlerDependencies {
  library: LibraryService;
  metadata: MetadataService;
  folders: FoldersService;
  subscriptions: SubscriptionsService;
  downloads: DownloadService;
  danmaku: DanmakuService;
  comments: CommentsService;
  accounts: AccountsService;
  values: SettingsService;
  schedules: ScheduleRepository;
  timezone: string;
}

function videoRef({ job }: JobContext) {
  const aid = integer(job.payload.aid || job.target);
  return { aid, bvid: text(job.payload.bvid) || av2bv(aid) };
}

// 抢救快照与后续常规抓取必须使用不同去重键，否则 P0 快照会吞掉首次完整抓取。
function snapshotRequests(context: JobContext, result: MetadataResult): JobRequest[] {
  return ['danmaku', 'comment'].map((type) => ({
    type,
    target: String(result.aid),
    priority: 0,
    payload: { aid: result.aid, bvid: result.bvid, cids: result.cids, snapshot: true },
    dedup_key: `${type}:${result.aid}:snapshot`,
    sort_key: context.job.sort_key,
  }));
}

/** 保留 P0 快照与 P2 首次抓取的独立去重键；回填的预算游标仅由后续任务携带。 */
export function defaultRegistry(deps: HandlerDependencies): JobRegistry {
  const date = new Intl.DateTimeFormat('en', {
    timeZone: deps.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const video =
    (handler: JobSpec['handler']): JobSpec['handler'] =>
    async (context) => {
      // 执行前发现视频已被排除时直接完成遗留任务，不再发起远端请求。
      if (!deps.library.excluded(videoRef(context).aid)) return handler(context);
    };

  const downloadable = async (context: JobContext) => {
    const { aid, bvid } = videoRef(context),
      found = deps.library.video(aid);
    if (found && deps.library.pages(aid).some((page) => page.removed_at === null))
      return found.remote_status === 'normal';
    const result = await deps.metadata.refresh(aid, bvid, { priority: context.job.priority, signal: context.signal });
    return result.downloadable && result.cids.length > 0;
  };

  return new JobRegistry([
    {
      type: 'rescue',
      priority: 0,
      handler: video(async (context) => {
        const { aid, bvid } = videoRef(context),
          payload = context.job.payload;
        const result = await deps.metadata.refresh(aid, bvid, {
          priority: 0,
          fallback: payload.media ? object(payload.media) : undefined,
          signal: context.signal,
        });
        if (!result.downloadable) return [];

        const followUps = snapshotRequests(context, result);
        if (payload.download !== false)
          followUps.push({
            type: 'download',
            target: context.job.target,
            priority: 1,
            // 下载只带身份和排序所需字段，不继续携带整份收藏快照。
            payload: Object.fromEntries(
              Object.entries(payload).filter(([key]) => ['aid', 'bvid', 'fav_time'].includes(key)),
            ),
            sort_key:
              typeof payload.fav_time === 'number'
                ? -Math.trunc(payload.fav_time)
                : typeof payload.fav_time === 'bigint'
                  ? -payload.fav_time
                  : 0,
          });
        return followUps;
      }),
    },
    {
      type: 'meta_refresh',
      priority: 3,
      handler: video(async (context) => {
        const { aid, bvid } = videoRef(context),
          result = await deps.metadata.refresh(aid, bvid, { priority: context.job.priority, signal: context.signal });
        return result.downloadable && deps.library.hasNewPages(aid)
          ? [{ type: 'download', target: String(aid), priority: 1, payload: { aid, bvid } }]
          : [];
      }),
    },
    {
      type: 'folder_sync',
      priority: 0,
      handler: async (context) => {
        const id = integer(context.job.payload.media_id || context.job.target);
        try {
          await deps.folders.sync(
            id,
            Boolean(context.job.payload.full),
            async () => {
              context.heartbeat();
              context.signal.throwIfAborted();
            },
            context.signal,
          );
        } catch (error) {
          if (error instanceof DomainError && error.kind === 'not_found')
            throw new PermanentJobError(`folder ${id} not found`);
          throw error;
        }
      },
    },
    {
      type: 'subscription_sync',
      priority: 0,
      handler: async (context) => {
        const id = integer(context.job.payload.subscription_id || context.job.target);
        try {
          await deps.subscriptions.sync(
            id,
            Boolean(context.job.payload.full),
            async () => {
              context.heartbeat();
              context.signal.throwIfAborted();
            },
            context.signal,
          );
        } catch (error) {
          if (error instanceof DomainError && error.kind === 'not_found')
            throw new PermanentJobError(`subscription ${id} not found`);
          throw error;
        }
      },
    },
    {
      type: 'download',
      priority: 1,
      lease: 600,
      handler: video(async (context) => {
        if (await downloadable(context))
          await deps.downloads.download(videoRef(context).aid, {
            upgrade: Boolean(context.job.payload.upgrade),
            priority: context.job.priority,
            signal: context.signal,
          });
      }),
    },
    {
      type: 'quality_probe',
      priority: 3,
      handler: video(async (context) => {
        const { aid, bvid } = videoRef(context);
        return (await downloadable(context)) && (await deps.downloads.betterAvailable(aid, context.signal))
          ? [{ type: 'download', target: String(aid), priority: 1, payload: { aid, bvid, upgrade: true } }]
          : [];
      }),
    },
    {
      type: 'danmaku',
      priority: 3,
      handler: video(async (context) => {
        const { aid } = videoRef(context);
        await deps.danmaku.fetch(aid, {
          cids: array(context.job.payload.cids).map(integer),
          priority: context.job.priority,
          signal: context.signal,
        });
        if (context.job.payload.snapshot) return [];

        // 抢救快照不推进正常抓取标记，历史回填要等普通弹幕抓取后再补排。
        deps.schedules.markRefreshed('danmaku', aid, context.clock.now());
        return deps.values.runtime().history_danmaku_enabled ? deps.library.pendingHistory([aid]) : [];
      }),
    },
    {
      type: 'danmaku_history',
      priority: 4,
      handler: video(async (context) => {
        if (!deps.values.runtime().history_danmaku_enabled) return [];
        if (!deps.accounts.loggedIn)
          throw new NotLoggedInError('danmaku_history', -101, 'history danmaku needs a login');

        const { aid, bvid } = videoRef(context);
        const day = Object.fromEntries(
          date.formatToParts(new Date(context.job.created_at)).map((part) => [part.type, part.value]),
        );
        // 截止日固定于首批任务创建日并随续跑传递，避免长回填不断追赶新的日期。
        const until = text(context.job.payload.until) || `${day.year}-${day.month}-${day.day}`;
        const report = await deps.danmaku.backfill(aid, until, {
          priority: context.job.priority,
          signal: context.signal,
        });

        return report.finished
          ? []
          : [
              {
                type: 'danmaku_history',
                target: String(aid),
                priority: 4,
                sort_key: context.job.sort_key,
                payload: { aid, bvid, until },
              },
            ];
      }),
    },
    {
      type: 'comment',
      priority: 3,
      handler: video(async (context) => {
        const { aid } = videoRef(context);
        const report = await deps.comments.fetch(aid, {
          snapshot: Boolean(context.job.payload.snapshot),
          priority: context.job.priority,
          signal: context.signal,
        });
        if (!report || context.job.payload.snapshot) return [];

        deps.schedules.markRefreshed('comment', aid, context.clock.now());
        return deps.library.pendingComments(undefined, [aid]);
      }),
    },
    {
      type: 'comment_full',
      priority: 4,
      handler: video(async (context) => {
        const { aid, bvid } = videoRef(context),
          report = await deps.comments.fetchFull(aid, FullCursor.fromPayload(context.job.payload), {
            priority: context.job.priority,
            signal: context.signal,
          });
        // 分批完成正常结算，下一批携带游标创建新任务，不借用失败重试来续跑。
        return report?.next
          ? [
              {
                type: 'comment_full',
                target: String(aid),
                priority: 4,
                sort_key: context.job.sort_key,
                payload: { aid, bvid, ...report.next.payload() },
              },
            ]
          : [];
      }),
    },
  ]);
}
