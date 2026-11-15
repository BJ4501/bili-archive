import { integer } from '../shared/json.js';
import { addSeconds, dbTime, systemClock, type Clock } from '../shared/time.js';
import { retryDelay } from './policy.js';
import type { JobRepository } from './repository.js';
import { JobConflictError, type ClaimOptions, type JobFilter, type JobRequest, type JobView } from './types.js';

/** 活跃任务去重、租约与结算共用 IMMEDIATE 事务，完整保留旧任务的重试预算。 */
export class JobQueue {
  onChange?: () => void;
  onCancel?: (id: bigint) => void;
  constructor(
    private readonly repository: JobRepository,
    readonly clock: Clock = systemClock,
  ) {}
  enqueue(request: JobRequest): [JobView, boolean] {
    if (!Number.isInteger(request.priority) || request.priority < 0 || request.priority > 4)
      throw new RangeError('invalid priority');
    const result = this.repository.transaction((): [JobView, boolean] => {
      const key = request.dedup_key || `${request.type}:${request.target}`,
        now = this.clock.now();
      const existing = this.repository.active(key);
      if (!existing) return [this.repository.create(request, key, now), true];
      if (existing.status !== 'queued') return [existing, false];
      const sort = integer(request.sort_key ?? 0),
        runAt = request.run_at ?? now;
      return [
        this.repository.update(existing.id, {
          priority: Math.min(existing.priority, request.priority),
          sort_key: existing.sort_key < sort ? existing.sort_key : sort,
          next_run_at: dbTime(existing.next_run_at) < dbTime(runAt) ? existing.next_run_at : runAt,
          payload: { ...existing.payload, ...request.payload },
        }),
        false,
      ];
    });
    this.onChange?.();
    return result;
  }
  claim(owner: string, lease: number, options: ClaimOptions = {}): JobView[] {
    if ((options.limit ?? 1) <= 0) return [];
    const now = this.clock.now();
    return this.repository.transaction(() =>
      this.repository.due(now, options).map((job) =>
        this.repository.update(job.id, {
          status: 'running',
          attempts: job.attempts + 1,
          lease_owner: owner,
          lease_expires_at: addSeconds(now, lease),
        }),
      ),
    );
  }
  heartbeat(id: bigint, owner: string, lease: number): boolean {
    return this.repository.transaction(() => {
      if (!this.repository.owned(id, owner)) return false;
      this.repository.update(id, { lease_expires_at: addSeconds(this.clock.now(), lease) });
      return true;
    });
  }
  complete(id: bigint, owner: string, followUps: readonly JobRequest[] = []): boolean {
    return this.repository.transaction(() => {
      if (!this.repository.owned(id, owner)) return false;
      this.repository.update(id, { status: 'succeeded', lease_owner: null, lease_expires_at: null, error: null });
      for (const request of followUps) this.enqueue(request);
      return true;
    });
  }
  private failure(job: JobView, error: string, retryable: boolean): JobView {
    const delay = retryable ? retryDelay(job.attempts) : null;
    return this.repository.update(job.id, {
      error: Array.from(error).slice(0, 4000).join(''),
      lease_owner: null,
      lease_expires_at: null,
      status: delay === null ? 'failed' : 'queued',
      ...(delay === null ? {} : { next_run_at: addSeconds(this.clock.now(), delay) }),
    });
  }
  fail(id: bigint, owner: string, error: string, retryable = true): JobView | null {
    return this.repository.transaction(() => {
      const job = this.repository.owned(id, owner);
      return job ? this.failure(job, error, retryable) : null;
    });
  }
  defer(id: bigint, owner: string, until: string, reason = ''): boolean {
    return this.repository.transaction(() => {
      const job = this.repository.owned(id, owner);
      if (!job) return false;
      this.repository.update(id, {
        status: 'queued',
        attempts: Math.max(0, job.attempts - 1),
        next_run_at: until,
        lease_owner: null,
        lease_expires_at: null,
        error: reason || job.error,
      });
      return true;
    });
  }
  reclaimExpired(allRunning = false): JobView[] {
    const now = this.clock.now();
    return this.repository.transaction(() =>
      this.repository.expired(now, allRunning).map((job) => {
        const failed = this.failure(job, 'lease expired', true);
        return failed.status === 'queued' ? this.repository.update(job.id, { next_run_at: now }) : failed;
      }),
    );
  }
  cancel(id: bigint): boolean {
    const cancelled = this.repository.transaction(() => {
      const job = this.repository.get(id);
      if (!job || !['queued', 'running'].includes(job.status)) return false;
      this.repository.update(id, { status: 'cancelled', lease_owner: null, lease_expires_at: null });
      return true;
    });
    if (cancelled) {
      this.onCancel?.(id);
      this.onChange?.();
    }
    return cancelled;
  }
  retry(id: bigint): JobView | null {
    const result = this.repository.transaction(() => {
      const job = this.repository.get(id);
      if (!job || !['failed', 'cancelled'].includes(job.status)) return null;
      const active = this.repository.active(job.dedup_key);
      if (active) throw new JobConflictError(job.dedup_key, active.id);
      return this.repository.update(id, { status: 'queued', attempts: 0, error: null, next_run_at: this.clock.now() });
    });
    if (result) this.onChange?.();
    return result;
  }
  get(id: bigint): JobView | null {
    return this.repository.get(id);
  }
  list(filter: JobFilter = {}): JobView[] {
    return this.repository.list(filter);
  }
  count(filter: JobFilter = {}): number {
    return this.repository.count(filter);
  }
  counts() {
    return this.repository.counts();
  }
  nextDueAt(exclude: readonly number[] = []): string | null {
    return this.repository.nextDue(exclude);
  }
}
