import { Notification } from '../../shared/async.js';

export class TokenBucket {
  tokens: number;
  private updated: number;
  constructor(
    public rate: number,
    readonly capacity: number,
    now: number,
  ) {
    if (rate <= 0) throw new RangeError('rate must be positive');
    this.tokens = capacity;
    this.updated = now;
  }
  private refill(now: number): void {
    if (now > this.updated) {
      this.tokens = Math.min(this.capacity, this.tokens + (now - this.updated) * this.rate);
      this.updated = now;
    }
  }
  waitTime(now: number): number {
    this.refill(now);
    return this.tokens >= 1 ? 0 : (1 - this.tokens) / this.rate;
  }
  take(now: number): void {
    this.refill(now);
    this.tokens--;
  }
  setRate(rate: number, now: number): void {
    if (rate <= 0) throw new RangeError('rate must be positive');
    this.refill(now);
    this.rate = rate;
  }
}

/** 按优先级分配全局请求令牌，独立配额耗尽的队列不阻塞其他优先级。 */
export class RateLimiter {
  private readonly global: TokenBucket;
  private readonly buckets = new Map<number, TokenBucket>();
  private readonly changed = new Notification();
  private readonly waiters: { priority: number; sequence: number }[] = [];
  private sequence = 0;
  readonly quotas: Readonly<Record<number, number>>;
  private readonly now: () => number;
  constructor(rate: number, options: { burst?: number; quotas?: Record<number, number>; now?: () => number } = {}) {
    this.now = options.now ?? (() => performance.now() / 1000);
    this.quotas = { ...options.quotas };
    const burst = options.burst ?? 1,
      now = this.now();
    this.global = new TokenBucket(rate, burst, now);
    for (const [priority, share] of Object.entries(this.quotas))
      this.buckets.set(Number(priority), new TokenBucket(rate * share, burst, now));
  }
  get rate(): number {
    return this.global.rate;
  }
  get waiting(): number {
    return this.waiters.length;
  }
  setRate(rate: number): void {
    const now = this.now();
    this.global.setRate(rate, now);
    for (const [priority, bucket] of this.buckets) bucket.setRate(rate * this.quotas[priority]!, now);
    this.changed.notify();
  }
  async acquire(priority = 3, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const entry = { priority, sequence: this.sequence++ };
    this.waiters.push(entry);
    this.waiters.sort((a, b) => a.priority - b.priority || a.sequence - b.sequence);
    try {
      for (;;) {
        signal?.throwIfAborted();
        const delay = this.tryGrant(entry);
        if (delay === 0) return;
        await this.changed.wait(delay, signal);
      }
    } finally {
      const index = this.waiters.indexOf(entry);
      if (index >= 0) this.waiters.splice(index, 1);
      this.changed.notify();
    }
  }
  private tryGrant(entry: { priority: number; sequence: number }): number {
    const now = this.now();
    for (const waiter of this.waiters) {
      const bucket = this.buckets.get(waiter.priority);
      const quotaWait = bucket?.waitTime(now) ?? 0;
      if (quotaWait > 0) {
        if (waiter === entry) return quotaWait;
        continue;
      }
      if (waiter !== entry) return Infinity;
      const globalWait = this.global.waitTime(now);
      if (globalWait > 0) return globalWait;
      this.global.take(now);
      bucket?.take(now);
      this.waiters.splice(this.waiters.indexOf(entry), 1);
      return 0;
    }
    return Infinity;
  }
}
