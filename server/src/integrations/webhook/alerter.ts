import type { Logger } from 'pino';
import type { HttpTransport } from '../../infrastructure/http/transport.js';
import { stringifyJson, type JsonObject } from '../../shared/json.js';
import { epoch, type Clock } from '../../shared/time.js';

export type AlertKind =
  'credential_invalid' | 'circuit_open' | 'disk_low' | 'consecutive_failures' | 'endpoint_success_drop';

/** 本地告警记录，delivered 仅按 Webhook HTTP 状态判断；未配置地址时为 false。 */
export interface Alert extends JsonObject {
  kind: AlertKind;
  key: string;
  message: string;
  details: JsonObject;
  at: string;
  delivered: boolean;
}

/** 按事件和 key 去重，恢复后可再次触发；投递失败也遵守默认六小时冷却，避免放大故障。 */
export class Alerter {
  private readonly fired = new Map<string, number>();
  private readonly recent: Alert[] = [];

  constructor(
    private readonly transport: HttpTransport,
    private readonly url: () => string,
    private readonly clock: Clock,
    private readonly logger: Logger,
    readonly cooldown = 21600,
  ) {}

  /** 恢复只解除同键冷却，不移除管理端可见的历史告警。 */
  clear(kind: AlertKind, key = ''): void {
    this.fired.delete(`${kind}:${key}`);
  }

  /** 冷却中返回 null；未配置 Webhook 仍保留本地告警，取消异常不作为投递失败吞掉。 */
  async fire(
    kind: AlertKind,
    message: string,
    details: JsonObject = {},
    key = '',
    signal?: AbortSignal,
  ): Promise<Alert | null> {
    const at = this.clock.now(),
      now = epoch(at),
      identity = `${kind}:${key}`,
      previous = this.fired.get(identity);
    if (previous !== undefined && now - previous < this.cooldown) return null;

    // 投递前就占用冷却，外部服务持续故障时也不会形成重复请求风暴。
    this.fired.set(identity, now);
    this.logger.warn({ kind, key }, message);
    const alert: Alert = { kind, key, message, details, at, delivered: false },
      url = this.url();

    if (url) {
      try {
        const response = await this.transport.request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeout: 10,
          signal,
          body: stringifyJson({
            app: 'bili-archive',
            event: kind,
            key,
            message,
            text: `[bili-archive] ${message}`,
            details,
            at,
          }),
        });
        await response.body.dump();
        alert.delivered = response.status < 400;
        if (!alert.delivered) this.logger.warn({ status: response.status }, 'webhook delivery failed');
      } catch (error) {
        if (signal?.aborted) throw error;
        this.logger.warn({ error_type: error instanceof Error ? error.name : 'Error' }, 'webhook delivery failed');
      }
    }

    this.recent.unshift(alert);
    this.recent.splice(50);
    return alert;
  }

  snapshot(): Alert[] {
    return this.recent.map((alert) => ({ ...alert, details: { ...alert.details } }));
  }
}
