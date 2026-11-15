import type { Logger } from 'pino';
import type { JobQueue } from '../jobs/queue.js';
import type { ScheduleRepository } from '../jobs/schedule-repository.js';
import type { LibraryService } from '../modules/library/service.js';
import type { SettingsService } from '../modules/settings/service.js';
import type { JobScheduler } from './scheduler.js';
import type { Worker } from './worker.js';

/** 显式拥有后台循环；关闭时先中止所有任务，再等写入与续租结束。 */
export class JobSystem {
  private tasks: Promise<void>[] = [];
  started = false;

  constructor(
    readonly worker: Worker,
    readonly scheduler: JobScheduler,
    private readonly queue: JobQueue,
    private readonly library: LibraryService,
    private readonly values: SettingsService,
    private readonly schedules: ScheduleRepository,
    private readonly logger: Logger,
  ) {}

  /** 恢复中断任务并补排回填后才启动循环；已关闭的实例不复用。 */
  start(): void {
    if (this.started) return;

    this.worker.start();
    this.sweepHistory();
    this.sweepComments();
    this.started = true;
    this.tasks = [this.worker.runForever(), this.scheduler.runForever()];
  }

  /** 仅为已有普通弹幕抓取成功记录的视频补排历史任务，沿用队列去重。 */
  sweepHistory(): number {
    if (!this.values.runtime().history_danmaku_enabled) return 0;

    return this.schedules.transaction(() =>
      this.library
        .pendingHistory(undefined, true)
        .reduce((count, request) => count + Number(this.queue.enqueue(request)[1]), 0),
    );
  }

  sweepComments(): number {
    return this.schedules.transaction(() =>
      this.library.pendingComments().reduce((count, request) => count + Number(this.queue.enqueue(request)[1]), 0),
    );
  }

  /** 先停止调度，再中断执行并等待循环退出，调用方随后才能关闭网络与数据库。 */
  async stop(): Promise<void> {
    this.scheduler.stop();
    await this.worker.shutdown();
    await Promise.all(this.tasks);
    this.tasks = [];
    this.started = false;
    this.logger.info('background runtime stopped');
  }
}
