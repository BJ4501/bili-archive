import type { QuietWindow, RuntimeSettings } from '../config/settings.js';
import { diskUsage, type DiskUsage } from '../infrastructure/storage/disk.js';
import type { JsonObject } from '../shared/json.js';

export type PauseReason = 'circuit_open' | 'logged_out' | 'disk_low' | 'quiet_hours';

/** 文件系统探测错误沿用不暂停策略，同时保留 null 供管理端区分未知容量。 */
export class DiskGuard {
  constructor(
    readonly path: string,
    private readonly runtime: () => Pick<RuntimeSettings, 'disk_min_free_ratio' | 'disk_min_free_bytes'>,
    private readonly usage: (path: string) => DiskUsage = diskUsage,
  ) {}

  snapshot(): JsonObject & { low: boolean } {
    const runtime = this.runtime(),
      limits = { min_free_ratio: runtime.disk_min_free_ratio, min_free_bytes: runtime.disk_min_free_bytes };
    let usage: DiskUsage;
    try {
      usage = this.usage(this.path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error)) throw error;
      return { total: null, free: null, low: false, ...limits };
    }

    return {
      ...usage,
      ...limits,
      low:
        usage.free < BigInt(runtime.disk_min_free_bytes) ||
        (usage.total > 0n && Number(usage.free) / Number(usage.total) < runtime.disk_min_free_ratio),
    };
  }
}

/** 熔断阻止领取 API 任务；登录、磁盘和静默时段只限制 P1 下载。 */
export class PauseState {
  constructor(
    readonly apiPausedFor = 0,
    readonly downloadReasons: PauseReason[] = [],
  ) {}

  get apiPaused(): boolean {
    return this.apiPausedFor > 0;
  }

  reasons(): PauseReason[] {
    return [...(this.apiPaused ? ['circuit_open' as const] : []), ...this.downloadReasons];
  }
}

/** 汇总登录、磁盘、静默时段和熔断状态，只产生领取门控，不直接取消已运行任务。 */
export class Gates {
  private readonly formatter: Intl.DateTimeFormat;

  constructor(
    readonly breaker: { pausedFor(): number },
    private readonly loggedIn: () => boolean,
    private readonly disk: DiskGuard,
    tz = 'Asia/Shanghai',
  ) {
    this.formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  }

  /** 按配置时区判断日内左闭右开窗口；允许跨午夜，起止相同表示全天静默。 */
  quiet(now: string, windows: readonly QuietWindow[]): boolean {
    const parts = Object.fromEntries(
      this.formatter.formatToParts(new Date(now)).map((part) => [part.type, part.value]),
    );
    const seconds =
      Number(parts.hour) * 3600 +
      Number(parts.minute) * 60 +
      Number(parts.second) +
      Number(`0.${/\.(\d+)/.exec(now)?.[1] ?? '0'}`);
    return windows.some(
      ({ start, end }) =>
        start === end || (start < end ? seconds >= start && seconds < end : seconds >= start || seconds < end),
    );
  }

  evaluate(now: string, windows: readonly QuietWindow[]): PauseState {
    const reasons: PauseReason[] = [];
    if (!this.loggedIn()) reasons.push('logged_out');
    if (this.disk.snapshot().low) reasons.push('disk_low');
    if (this.quiet(now, windows)) reasons.push('quiet_hours');
    return new PauseState(this.breaker.pausedFor(), reasons);
  }
}
