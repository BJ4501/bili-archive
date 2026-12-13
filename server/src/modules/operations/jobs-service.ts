import type { JobQueue } from '../../jobs/queue.js';
import { JOB_STATUSES, JobConflictError, type JobView } from '../../jobs/types.js';
import { DomainError } from '../../shared/errors.js';
import type { JsonObject } from '../../shared/json.js';
import { apiTime } from '../../shared/time.js';
import { enumList } from '../library/service.js';

/** 管理端只操作任务状态，运行中的取消由队列通知 Worker。 */
export class JobsService {
  constructor(private readonly queue: JobQueue) {}

  /** items 和 total 按筛选条件计算，counts 保持全队列统计，供优先级总览使用。 */
  list(query: {
    q?: string;
    include_video?: boolean;
    status?: string;
    priority?: number;
    type?: string;
    page: number;
    page_size: number;
  }): JsonObject {
    const filter = {
      statuses: enumList(query.status, JOB_STATUSES, 'JobStatus'),
      priority: query.priority,
      job_type: query.type,
      q: query.q?.trim(),
      include_video: query.include_video,
    };
    const counts = this.queue.counts();
    return {
      items: this.queue
        .list({ ...filter, offset: (query.page - 1) * query.page_size, limit: query.page_size })
        .map(jobView),
      total: this.queue.count(filter),
      page: query.page,
      page_size: query.page_size,
      counts: Object.fromEntries([0, 1, 2, 3, 4].map((priority) => [String(priority), counts[String(priority)] ?? {}])),
    };
  }

  private existing(id: bigint): JobView {
    const job = this.queue.get(id);
    if (!job) throw new DomainError('not_found', 'unknown job');
    return job;
  }

  /** 未知任务报 404，不可重试或去重冲突报 409，不新建另一个手动任务。 */
  retry(id: bigint): JobView {
    const job = this.existing(id);

    try {
      const retried = this.queue.retry(id);
      if (retried) return jobView(retried);
    } catch (error) {
      if (error instanceof JobConflictError) throw new DomainError('conflict', error.message);
      throw error;
    }
    throw new DomainError('conflict', `job is ${job.status}`);
  }

  cancel(id: bigint): JobView {
    const job = this.existing(id);
    if (!this.queue.cancel(id)) throw new DomainError('conflict', `job is ${job.status}`);
    return jobView(this.existing(id));
  }
}

function jobView(job: JobView): JobView {
  return {
    ...job,
    created_at: apiTime(job.created_at)!,
    next_run_at: apiTime(job.next_run_at)!,
    lease_expires_at: apiTime(job.lease_expires_at),
  };
}
