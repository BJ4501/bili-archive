import { number, text, type JsonObject } from '../../shared/json.js';
import { CircuitOpenError } from './errors.js';

export type CircuitState = 'closed' | 'open' | 'half_open';

/** 可持久化的熔断状态，时间字段均为 Unix 秒，进行中的探测不持久化。 */
export type CircuitSnapshot = {
  state: CircuitState;
  level: number;
  open_until: number;
  trips: number;
  reason: string;
  opened_at: number;
  recovered_at: number;
};

export const MANUAL_VERIFY_NOTICE = 'B 站触发风控，请在浏览器中手动完成验证后等待自动恢复';

/** 风控暂停后串行探测，默认两次成功恢复；重复风控在记忆窗口内指数退避。 */
export class CircuitBreaker {
  private value: CircuitSnapshot = {
    state: 'closed',
    level: 0,
    open_until: 0,
    trips: 0,
    reason: '',
    opened_at: 0,
    recovered_at: 0,
  };
  private probeInFlight = false;
  private probeOk = 0;

  constructor(
    private readonly options: {
      basePause?: readonly [number, number];
      maxPause?: number;
      probeSuccesses?: number;
      levelMemory?: number;
      now?: () => number;
      random?: () => number;
    } = {},
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now() / 1000;
  }

  get state(): CircuitState {
    return this.value.state;
  }

  /** 仅检查是否需暂停，不占用探测名额；真正发送前再由 check 领取。 */
  raiseIfPaused(): void {
    const now = this.now();
    if (this.state === 'open' && now < this.value.open_until)
      throw new CircuitOpenError(this.value.open_until, this.value.reason);
    if (this.state === 'half_open' && this.probeInFlight) throw new CircuitOpenError(now, 'probing');
  }

  pausedFor(): number {
    return this.state === 'open' ? Math.max(0, this.value.open_until - this.now()) : 0;
  }

  /** 冷却结束后只允许一个半开探测，返回值须随本次请求传给成功或释放处理。 */
  check(): boolean {
    this.raiseIfPaused();
    if (this.state === 'open') {
      this.value.state = 'half_open';
      this.probeOk = 0;
      this.probeInFlight = false;
    }
    if (this.state === 'half_open') {
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  /** 只统计半开阶段发出的探测，熔断前已在途请求的迟到成功不能提前关闭熔断。 */
  recordSuccess(probe: boolean): boolean {
    if (!probe || this.state !== 'half_open') return false;
    this.probeInFlight = false;
    if (++this.probeOk < (this.options.probeSuccesses ?? 2)) return false;
    this.value.state = 'closed';
    this.value.recovered_at = this.now();
    return true;
  }

  /** 网络失败释放探测占位，但不计作恢复成功，也不自动延长当前冷却。 */
  release(probe: boolean): void {
    if (probe) this.probeInFlight = false;
  }

  /** 已 open 时忽略重复风控，避免并发失败反复叠加暂停；近期恢复后再触发则升级。 */
  trip(reason: string): boolean {
    if (this.state === 'open') return false;

    const now = this.now();
    const recent = this.value.recovered_at !== 0 && now - this.value.recovered_at < (this.options.levelMemory ?? 21600);
    this.value.level = this.state === 'half_open' || recent ? this.value.level + 1 : 0;
    const [low, high] = this.options.basePause ?? [1800, 3600];
    const pause = Math.min(
      this.options.maxPause ?? 43200,
      (low + (this.options.random?.() ?? Math.random()) * (high - low)) * 2 ** this.value.level,
    );

    Object.assign(this.value, {
      state: 'open',
      open_until: now + pause,
      opened_at: now,
      reason,
      trips: this.value.trips + 1,
    });
    this.probeInFlight = false;
    return true;
  }

  /** 解除当前暂停但保留等级和历史，记忆窗口内再次触发仍会升级退避。 */
  reset(): void {
    this.value.state = 'closed';
    this.value.recovered_at = this.now();
    this.probeInFlight = false;
  }

  snapshot(): CircuitSnapshot {
    return { ...this.value };
  }

  /** 半开探测不能跨进程继承，恢复为 open，由下一次请求重新进入探测。 */
  restore(data: JsonObject): void {
    const state = text(data.state, 'closed');
    if (!['closed', 'open', 'half_open'].includes(state)) throw new TypeError('invalid circuit state');

    this.value = {
      state: state === 'half_open' ? 'open' : (state as CircuitState),
      level: number(data.level),
      open_until: number(data.open_until),
      trips: number(data.trips),
      reason: text(data.reason),
      opened_at: number(data.opened_at),
      recovered_at: number(data.recovered_at),
    };
  }

  status(): JsonObject {
    const paused = this.state !== 'closed';
    return {
      state: this.state,
      reason: this.value.reason,
      level: this.value.level,
      trips: this.value.trips,
      open_until: paused ? this.value.open_until : null,
      retry_in: paused ? Math.max(0, this.value.open_until - this.now()) : 0,
      notice: paused ? MANUAL_VERIFY_NOTICE : '',
    };
  }
}
