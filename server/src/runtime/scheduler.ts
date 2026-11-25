import type { Logger } from 'pino';
import { jittered } from '../jobs/policy.js';
import type { JobQueue } from '../jobs/queue.js';
import type { ScheduleRepository } from '../jobs/schedule-repository.js';
import { decide } from '../jobs/schedules.js';
import { FOLDER_SYNC, SUBSCRIPTION_SYNC, type JobView } from '../jobs/types.js';
import type { FoldersService } from '../modules/library/folders-service.js';
import type { SubscriptionsService } from '../modules/library/subscriptions-service.js';
import type { SettingsService } from '../modules/settings/service.js';
import { integer, optionalObject, text, type JsonObject } from '../shared/json.js';
import { addSeconds, epoch, optionalTime, type Clock } from '../shared/time.js';

/** 进程内周期维护；interval 以秒计，省略 uses_api 时受 B 站熔断限制。 */
export interface Periodic {
  name: string;
  interval: number;
  action(signal: AbortSignal): Promise<unknown>;
  uses_api?: boolean;
  jitter?: number;
  next_at?: string;
}

const FULL_SYNC_KEY = 'scheduler.folder_full_sync',
  FULL_SYNC_EVERY = 86400,
  REFRESH_BATCH = 200,
  MAX_IDLE = 60;

/** 收藏夹、订阅轮询与刷新调度只负责入队，API 熔断不阻止磁盘、备份和指标维护。 */
export class JobScheduler {
  private readonly folderDue = new Map<bigint, string>();
  private readonly subscriptionDue = new Map<bigint, string>();
  private readonly controller = new AbortController();

  constructor(
    private readonly queue: JobQueue,
    private readonly schedules: ScheduleRepository,
    private readonly folders: FoldersService,
    private readonly subscriptions: SubscriptionsService,
    private readonly values: SettingsService,
    private readonly clock: Clock,
    private readonly logger: Logger,
    readonly periodic: Periodic[] = [],
    private readonly apiPaused: () => boolean = () => false,
    private readonly random = Math.random,
  ) {}

  /** 增量轮询带抖动，距上次全量安排满一天时请求校准；去重合并与时间记录共用事务。 */
  pollFolders(now: string): JobView[] {
    const interval = this.values.runtime().poll_interval;
    return this.schedules.transaction(() => {
      const folders = this.folders.monitored(),
        monitored = new Set(folders.map((row) => integer(row.media_id)));
      for (const id of this.folderDue.keys()) if (!monitored.has(id)) this.folderDue.delete(id);

      const fullSync = { ...optionalObject(this.values.value(FULL_SYNC_KEY)) },
        created: JobView[] = [];
      for (const folder of folders) {
        const id = integer(folder.media_id),
          synced = optionalTime(folder.last_synced_at);
        const due =
          this.folderDue.get(id) ?? (synced === null ? now : addSeconds(synced, jittered(interval, this.random)));
        if (epoch(due) > epoch(now)) {
          this.folderDue.set(id, due);
          continue;
        }

        this.folderDue.set(id, addSeconds(now, jittered(interval, this.random)));
        const key = String(id),
          lastFull = fullSync[key],
          payload: JsonObject = { media_id: id };
        if (lastFull === undefined || lastFull === null || epoch(now) - epoch(text(lastFull)) >= FULL_SYNC_EVERY)
          payload.full = true;
        const [job, fresh] = this.queue.enqueue({
          type: 'folder_sync',
          target: key,
          priority: 0,
          sort_key: FOLDER_SYNC,
          payload,
        });
        // 记录全量任务被接受的时间，不是完成时间；运行中任务未接受 full 时不能记账。
        if (payload.full && job.payload.full) fullSync[key] = now;
        if (fresh) created.push(job);
      }

      this.values.put(FULL_SYNC_KEY, fullSync);
      return created;
    });
  }

  /** 订阅沿用收藏夹的轮询间隔与抖动；是否完整扫描由订阅服务自行判断。 */
  pollSubscriptions(now: string): JobView[] {
    const interval = this.values.runtime().poll_interval;
    return this.schedules.transaction(() => {
      const rows = this.subscriptions.monitored(),
        monitored = new Set(rows.map((row) => integer(row.id)));
      for (const id of this.subscriptionDue.keys()) if (!monitored.has(id)) this.subscriptionDue.delete(id);

      const created: JobView[] = [];
      for (const row of rows) {
        const id = integer(row.id),
          synced = optionalTime(row.last_synced_at);
        const due =
          this.subscriptionDue.get(id) ?? (synced === null ? now : addSeconds(synced, jittered(interval, this.random)));
        if (epoch(due) > epoch(now)) {
          this.subscriptionDue.set(id, due);
          continue;
        }

        this.subscriptionDue.set(id, addSeconds(now, jittered(interval, this.random)));
        const [job, fresh] = this.queue.enqueue({
          type: 'subscription_sync',
          target: String(id),
          priority: 0,
          sort_key: SUBSCRIPTION_SYNC,
          payload: { subscription_id: id },
        });
        if (fresh) created.push(job);
      }
      return created;
    });
  }

  /** 每轮限制刷新计划数量，入队与推进计划原子完成，避免崩溃后漏排或重复推进。 */
  enqueueRefreshes(now: string): JobView[] {
    return this.schedules.transaction(() => {
      const rows = this.schedules.due(now, REFRESH_BATCH),
        aids = rows.filter((row) => /^\d+$/.test(row.target_id)).map((row) => integer(row.target_id));
      const heat = this.schedules.heat(aids),
        created: JobView[] = [];
      for (const row of rows) {
        const decision = decide(row, /^\d+$/.test(row.target_id) ? heat.get(integer(row.target_id)) : undefined, now);
        if (decision.request) {
          const [job, fresh] = this.queue.enqueue(decision.request);
          if (fresh) created.push(job);
        }
        this.schedules.advance(row, decision);
      }
      return created;
    });
  }

  /** 周期维护串行执行且独立记错，单项失败不跳过后续本地维护。 */
  async tick(): Promise<JobView[]> {
    const now = this.clock.now(),
      created = [...this.pollFolders(now), ...this.pollSubscriptions(now), ...this.enqueueRefreshes(now)];
    for (const task of this.periodic) {
      this.controller.signal.throwIfAborted();
      if ((task.next_at && epoch(now) < epoch(task.next_at)) || (task.uses_api !== false && this.apiPaused())) continue;
      // 执行前推进下一次时间，失败也等待正常周期，避免持续故障形成紧密重试。
      task.next_at = addSeconds(now, jittered(task.interval, this.random, task.jitter ?? 0.1));
      try {
        await task.action(this.controller.signal);
      } catch (error) {
        if (this.controller.signal.aborted) throw error;
        this.logger.warn({ err: error, task: task.name }, 'periodic task failed');
      }
    }

    return created;
  }

  async runForever(): Promise<void> {
    while (!this.controller.signal.aborted) {
      try {
        await this.tick();
      } catch (error) {
        if (!this.controller.signal.aborted) this.logger.error({ err: error }, 'scheduler tick failed');
      }
      try {
        await this.clock.sleep(MAX_IDLE, this.controller.signal);
      } catch (error) {
        if (!this.controller.signal.aborted) throw error;
      }
    }
  }

  stop(): void {
    this.controller.abort();
  }
}
