import { number, text, type JsonObject } from '../../shared/json.js';
import { CircuitOpenError } from './errors.js';

export type CircuitState = 'closed' | 'open' | 'half_open';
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

/** 风控暂停后串行探测，两次成功恢复；重复风控在记忆窗口内指数退避。 */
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

  raiseIfPaused(): void {
    const now = this.now();
    if (this.state === 'open' && now < this.value.open_until)
      throw new CircuitOpenError(this.value.open_until, this.value.reason);
    if (this.state === 'half_open' && this.probeInFlight) throw new CircuitOpenError(now, 'probing');
  }
  pausedFor(): number {
    return this.state === 'open' ? Math.max(0, this.value.open_until - this.now()) : 0;
  }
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
  recordSuccess(probe: boolean): boolean {
    if (!probe || this.state !== 'half_open') return false;
    this.probeInFlight = false;
    if (++this.probeOk < (this.options.probeSuccesses ?? 2)) return false;
    this.value.state = 'closed';
    this.value.recovered_at = this.now();
    return true;
  }
  release(probe: boolean): void {
    if (probe) this.probeInFlight = false;
  }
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
  reset(): void {
    this.value.state = 'closed';
    this.value.recovered_at = this.now();
    this.probeInFlight = false;
  }
  snapshot(): CircuitSnapshot {
    return { ...this.value };
  }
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
