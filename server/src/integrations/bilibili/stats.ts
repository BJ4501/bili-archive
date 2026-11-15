import type { JsonObject } from '../../shared/json.js';

export type Outcome = 'ok' | 'api_error' | 'http_error' | 'risk';
type Counter = Record<Outcome, number> & { last_code: number | null; last_at: number | null };

/** 进程内接口统计；成功率衡量可达性，业务错误计入可达响应，风控和网络失败不计入。 */
export class EndpointStats {
  private readonly counters = new Map<string, Counter>();

  constructor(private readonly now: () => number = () => Date.now() / 1000) {}

  record(endpoint: string, outcome: Outcome, code: number | null = null): void {
    const counter = this.counters.get(endpoint) ?? {
      ok: 0,
      api_error: 0,
      http_error: 0,
      risk: 0,
      last_code: null,
      last_at: null,
    };
    counter[outcome]++;
    counter.last_code = code;
    counter.last_at = this.now();
    this.counters.set(endpoint, counter);
  }

  snapshot(): JsonObject {
    return Object.fromEntries(
      [...this.counters]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([endpoint, value]) => {
          const total = value.ok + value.api_error + value.http_error + value.risk;
          return [endpoint, { ...value, total, success_rate: total ? (value.ok + value.api_error) / total : null }];
        }),
    );
  }
}
