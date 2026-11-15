import { epoch, type Clock } from '../shared/time.js';

/** 单轮回填预算，请求次数与持续秒数任一耗尽即结束本轮。 */
export interface Budget {
  readonly requests: number;
  readonly duration: number;
}
export class BudgetSpent extends Error {}

// 低优先级回填分批让出执行槽位，每轮最多 60 次请求或五分钟。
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

  /** 请求前检查预算，耗尽时抛 BudgetSpent；未获准的请求不增加计数。 */
  spend(): void {
    if (this.spent) throw new BudgetSpent();
    this.counter.requests++;
  }
}
