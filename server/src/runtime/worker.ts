import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { Logger } from 'pino';
import { CircuitOpenError, NotLoggedInError, RiskControlError } from '../integrations/bilibili/errors.js';
import { PauseState, type Gates } from '../jobs/gates.js';
import type { JobOutcomes } from '../jobs/outcomes.js';
import type { JobQueue } from '../jobs/queue.js';
import { UnknownJobTypeError, type JobRegistry, type JobSpec } from '../jobs/registry.js';
import { DeferJob, PermanentJobError, type JobView } from '../jobs/types.js';
import type { SettingsService } from '../modules/settings/service.js';
import { Notification } from '../shared/async.js';
import { text, type JsonObject } from '../shared/json.js';
import { addSeconds, apiTime, epoch, fromEpoch, utc, type Clock } from '../shared/time.js';

const LAST_DOWNLOAD = 'jobs.last_download_started_at',
  RECLAIM_EVERY = 60,
  MAX_IDLE = 30,
  AUTH_RETRY = 1800;
interface Running {
  job: JobView;
  controller: AbortController;
  task: Promise<void>;
}

/** P1 与普通任务分通道占位；退出、取消和租约丢失均等待处理器停止后再释放资源。 */
export class Worker {
  private readonly active = new Map<bigint, Running>();
  private readonly notification = new Notification();
  private readonly stopSignal = new AbortController();
  private nextReclaim = 0;
  private waking = false;
  private lastDownloadStart: string | null = null;
  pause = new PauseState();
  readonly owner: string;

  constructor(
    readonly queue: JobQueue,
    private readonly registry: JobRegistry,
    private readonly options: {
      clock: Clock;
      gates: Gates;
      values: SettingsService;
      outcomes: JobOutcomes;
      logger: Logger;
      owner?: string;
      generalSlots?: number;
    },
  ) {
    this.owner = options.owner ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
    queue.onChange = () => this.wake();
    queue.onCancel = (id) => this.active.get(id)?.controller.abort();
  }

  /** 启动时回收全部 running，不等待租约到期；调用前必须确保旧运行实例已停止。 */
  start(): void {
    const value = this.options.values.value(LAST_DOWNLOAD);
    this.lastDownloadStart = value ? utc(text(value)) : null;
    const recovered = this.queue.reclaimExpired(true);
    if (recovered.length) this.options.logger.info({ count: recovered.length }, 'recovered interrupted jobs');
  }

  wake(): void {
    this.waking = true;
    this.notification.notify();
  }

  get running(): JobView[] {
    return [...this.active.values()].map((entry) => entry.job);
  }

  private free(download: boolean, slots: number): number {
    return Math.max(0, slots - this.running.filter((job) => (job.priority === 1) === download).length);
  }

  /** 按当前门控领取可用槽位，下载并发与普通槽位独立，不主动取消已运行任务。 */
  tick(): JobView[] {
    if (this.stopSignal.signal.aborted) return [];

    const { clock, values, gates, logger } = this.options,
      now = clock.now(),
      runtime = values.runtime();
    if (epoch(now) >= this.nextReclaim) {
      this.nextReclaim = epoch(now) + RECLAIM_EVERY;
      for (const job of this.queue.reclaimExpired())
        logger.warn({ job_id: job.id, status: job.status }, 'job lease expired');
    }

    this.pause = gates.evaluate(now, runtime.quiet_hours);
    const exclude_types = this.pause.apiPaused ? this.registry.apiTypes() : [],
      lease = this.registry.maxLease();
    // 批量领取先使用最大租约，处理器开始后再按各自 lease 续约。
    const started = this.queue.claim(this.owner, lease, {
      limit: this.free(false, this.options.generalSlots ?? 2),
      exclude_priorities: [1],
      exclude_types,
    });

    const due =
      this.lastDownloadStart && runtime.download_interval
        ? addSeconds(this.lastDownloadStart, runtime.download_interval)
        : null;
    const free = this.free(true, runtime.download_concurrency);
    if (!this.pause.downloadReasons.length && free && (!due || epoch(now) >= epoch(due))) {
      // 间隔约束开始时间而非完成时间；开启间隔后，每轮最多新增一个并发下载。
      const downloads = this.queue.claim(this.owner, lease, {
        limit: runtime.download_interval ? 1 : free,
        priorities: [1],
        exclude_types,
      });
      if (downloads.length) {
        this.lastDownloadStart = now;
        values.put(LAST_DOWNLOAD, now);
      }
      started.push(...downloads);
    }

    for (const job of started) this.launch(job);
    return started;
  }

  private launch(job: JobView): void {
    const controller = new AbortController();
    const task = this.run(job, controller)
      .catch((error: unknown) => {
        this.options.logger.error({ err: error, job_id: job.id }, 'job execution failed');
      })
      .finally(() => {
        // 处理器及其清理完成后才释放槽位，取消请求本身不等于任务已经停止。
        this.active.delete(job.id);
        this.wake();
      });
    this.active.set(job.id, { job, controller, task });
  }

  private async heartbeat(
    job: JobView,
    spec: Required<JobSpec>,
    controller: AbortController,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      // 在租约三分之一处续约，给调度延迟留出余量；归属丢失立即中止处理器。
      await this.options.clock.sleep(spec.lease / 3, signal);
      if (!this.queue.heartbeat(job.id, this.owner, spec.lease)) {
        controller.abort();
        return;
      }
    }
  }

  private async run(job: JobView, controller: AbortController): Promise<void> {
    let spec: Required<JobSpec>;
    try {
      spec = this.registry.get(job.type);
    } catch (error) {
      if (!(error instanceof UnknownJobTypeError)) throw error;
      this.queue.fail(job.id, this.owner, error.message, false);
      return;
    }

    const heartbeat = new AbortController(),
      signal = controller.signal;
    const beat = this.heartbeat(job, spec, controller, heartbeat.signal).catch((error: unknown) => {
      if (!heartbeat.signal.aborted) {
        this.options.logger.error({ err: error, job_id: job.id }, 'job heartbeat failed');
        controller.abort();
      }
    });

    try {
      const followUps = await spec.handler({
        job,
        clock: this.options.clock,
        signal,
        heartbeat: () => {
          const owned = this.queue.heartbeat(job.id, this.owner, spec.lease);
          if (!owned) controller.abort();
          return owned;
        },
      });
      // 处理器正常返回仍须重查取消，避免取消之后继续生成后续任务。
      signal.throwIfAborted();
      this.queue.complete(job.id, this.owner, followUps ?? []);
      this.options.outcomes.record(job.type, 'succeeded');
    } catch (error) {
      const now = this.options.clock.now();
      // 中断、登录和风控等待走延期，不消耗失败重试预算。
      if (signal.aborted) this.defer(job, now, 'interrupted');
      else if (error instanceof DeferJob) this.defer(job, error.until, error.reason);
      else if (error instanceof CircuitOpenError) this.defer(job, fromEpoch(error.retryAt), error.message);
      else if (error instanceof RiskControlError)
        this.defer(job, addSeconds(now, this.options.gates.breaker.pausedFor() || AUTH_RETRY), error.message);
      else if (error instanceof NotLoggedInError) this.defer(job, addSeconds(now, AUTH_RETRY), error.message);
      else {
        const permanent = error instanceof PermanentJobError;
        const message =
          error instanceof Error ? (permanent ? error.message : `${error.name}: ${error.message}`) : String(error);
        this.options.logger.warn({ job_id: job.id, type: job.type, error: message }, 'job failed');
        this.queue.fail(job.id, this.owner, message, !permanent);
        this.options.outcomes.record(job.type, 'failed', message);
      }
    } finally {
      heartbeat.abort();
      await beat;
    }
  }

  private defer(job: JobView, until: string, reason: string): void {
    // 状态或归属已变化时拒绝结算，避免覆盖取消或回收结果。
    this.queue.defer(job.id, this.owner, until, reason);
    this.options.outcomes.record(job.type, 'deferred');
  }

  async waitIdle(): Promise<void> {
    while (this.active.size) await Promise.all([...this.active.values()].map((entry) => entry.task));
  }

  async runForever(): Promise<void> {
    while (!this.stopSignal.signal.aborted) {
      this.waking = false;
      try {
        this.tick();
      } catch (error) {
        this.options.logger.error({ err: error }, 'worker tick failed');
      }
      // 本轮领取或结算可能同步触发唤醒，先消费标志，避免把通知丢掉后空等。
      if (this.waking) continue;

      try {
        await this.notification.wait(MAX_IDLE, this.stopSignal.signal);
      } catch (error) {
        if (!this.stopSignal.signal.aborted) throw error;
      }
    }
  }

  /** 停机中断由执行器退回队列，并等待所有处理器及心跳结束，不等同于手动取消。 */
  async shutdown(): Promise<void> {
    this.stopSignal.abort();
    for (const entry of this.active.values()) entry.controller.abort();
    await this.waitIdle();
  }

  status(): JsonObject {
    return {
      owner: this.owner,
      running: this.running.map(({ id, type, priority }) => ({ id, type, priority })),
      paused: this.pause.reasons(),
      circuit_retry_in: this.pause.apiPausedFor,
      last_download_start: apiTime(this.lastDownloadStart),
    };
  }
}
