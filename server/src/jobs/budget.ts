import { epoch, type Clock } from '../shared/time.js';

export interface Budget {
  readonly requests: number;
  readonly duration: number;
}
export class BudgetSpent extends Error {}
export const DEFAULT_BUDGET: Budget = { requests: 60, duration: 300 };

/** P4 单轮同时受请求数和耗时约束，续跑沿用业务 cursor，不消耗失败重试预算。 */
export class BudgetMeter {
  private readonly deadline: number;
  constructor(
    readonly budget: Budget,
    private readonly clock: Clock,
    readonly counter = { requests: 0 },
  ) {
    this.deadline = epoch(clock.now()) + budget.duration;
  }
  get spent(): boolean {
    return this.counter.requests >= this.budget.requests || epoch(this.clock.now()) >= this.deadline;
  }
  spend(): void {
    if (this.spent) throw new BudgetSpent();
    this.counter.requests++;
  }
}
