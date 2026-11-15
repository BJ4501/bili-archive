import { MANUAL_VERIFY_NOTICE, type CircuitBreaker } from '../integrations/bilibili/circuit.js';
import type { Alerter, AlertKind } from '../integrations/webhook/alerter.js';
import type { DiskGuard } from '../jobs/gates.js';
import type { JobOutcomes } from '../jobs/outcomes.js';
import type { AccountsService } from '../modules/accounts/service.js';
import { number, object, type JsonObject } from '../shared/json.js';

/** 每累计十次响应比较窗口；业务错误仍算可达，只有网络失败与风控拉低成功率。 */
export class DropDetector {
  private readonly base = new Map<string, [number, number]>();

  update(snapshot: JsonObject): JsonObject[] {
    const drops: JsonObject[] = [];
    for (const [endpoint, value] of Object.entries(snapshot)) {
      const counter = object(value),
        total = number(counter.total),
        answered = number(counter.ok) + number(counter.api_error);
      const [baseTotal, baseAnswered] = this.base.get(endpoint) ?? [0, 0],
        count = total - baseTotal;
      if (count < 10) continue;

      // 当前窗口与此前累计成功率比较，不是与上一个窗口比较；阈值同时约束绝对值和降幅。
      const rate = (answered - baseAnswered) / count,
        before = baseTotal ? baseAnswered / baseTotal : 1;
      if (rate < 0.7 && before - rate >= 0.3) drops.push({ endpoint, rate, before, n: count });
      this.base.set(endpoint, [total, answered]);
    }
    return drops;
  }
}

/** 汇总本地异常状态，告警的去重和发送限频交给 Alerter，不额外探测远端。 */
export class Watchdog {
  private readonly detector = new DropDetector();

  constructor(
    private readonly alerter: Alerter,
    private readonly accounts: AccountsService,
    private readonly breaker: CircuitBreaker,
    private readonly endpoints: () => JsonObject,
    private readonly outcomes: JobOutcomes,
    private readonly disk: DiskGuard,
  ) {}

  async check(signal?: AbortSignal): Promise<void> {
    const condition = async (kind: AlertKind, bad: boolean, message: string, details: JsonObject) => {
      if (bad) await this.alerter.fire(kind, message, details, '', signal);
      else this.alerter.clear(kind);
    };

    const account = this.accounts.current(),
      error = this.accounts.refreshError,
      expired = account.status === 'expired';
    await condition(
      'credential_invalid',
      expired || Boolean(error),
      expired ? 'B 站登录已失效，请重新扫码登录' : error,
      { mode: account.mode, mid: account.mid },
    );

    const status = this.breaker.status();
    await condition(
      'circuit_open',
      this.breaker.state !== 'closed',
      MANUAL_VERIFY_NOTICE,
      Object.fromEntries(['reason', 'level', 'trips', 'retry_in'].map((key) => [key, status[key]!])),
    );

    const disk = this.disk.snapshot();
    await condition(
      'disk_low',
      disk.low,
      `磁盘剩余空间不足（<${Math.round(number(disk.min_free_ratio) * 100)}% 或 <${number(disk.min_free_bytes) / 1024 ** 3} GB），已暂停视频下载`,
      { path: this.disk.path },
    );

    if (this.outcomes.streak >= 5)
      await this.alerter.fire(
        'consecutive_failures',
        `任务已连续失败 ${this.outcomes.streak} 次：${this.outcomes.lastError ?? ''}`.replace(/：$/, ''),
        { streak: this.outcomes.streak },
        '',
        signal,
      );
    // 只有成功使连败归零才清除此告警，延期不代表恢复。
    else if (!this.outcomes.streak) this.alerter.clear('consecutive_failures');

    for (const drop of this.detector.update(this.endpoints()))
      await this.alerter.fire(
        'endpoint_success_drop',
        `接口 ${drop.endpoint} 成功率骤降：${Math.round(number(drop.rate) * 100)}%（此前 ${Math.round(number(drop.before) * 100)}%）`,
        drop,
        String(drop.endpoint),
        signal,
      );
  }
}
