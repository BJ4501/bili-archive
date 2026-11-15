import type { JsonObject } from '../shared/json.js';

export type JobOutcome = 'succeeded' | 'failed' | 'deferred';

/** 计数从本次启动开始；延期不清空失败连击，成功清零连击但保留最近错误。 */
export class JobOutcomes {
  private readonly counts = new Map<string, Partial<Record<JobOutcome, number>>>();
  streak = 0;
  lastError: string | null = null;

  record(type: string, outcome: JobOutcome, error: string | null = null): void {
    const counts = this.counts.get(type) ?? {};
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    this.counts.set(type, counts);
    if (outcome === 'failed') {
      this.streak++;
      this.lastError = error;
    } else if (outcome === 'succeeded') this.streak = 0;
  }

  snapshot(): JsonObject {
    return {
      by_type: Object.fromEntries(
        [...this.counts].sort(([a], [b]) => a.localeCompare(b)).map(([type, counts]) => [type, { ...counts }]),
      ),
      failure_streak: this.streak,
      last_error: this.lastError,
    };
  }
}
