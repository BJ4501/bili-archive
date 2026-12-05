import { setTimeout as delay } from 'node:timers/promises';

export type Moment = Date | string;

/** UTC 墙钟用于持久化时间，单调秒数用于限流计时；sleep 接受秒并支持取消。 */
export interface Clock {
  now(): string;
  monotonic(): number;
  sleep(seconds: number, signal?: AbortSignal): Promise<void>;
}

/** SQLite 使用六位微秒 UTC 文本，读取时不经过会截断精度的 Date 往返。 */
export function utc(value: Moment = new Date()): string {
  const input = value instanceof Date ? value.toISOString() : value;
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(input);
  if (!match) throw new RangeError('timezone-aware datetime is required');

  const [year, month, day] = match[1]!.split('-').map(Number) as [number, number, number];
  const [hour, minute, second] = match[2]!.split(':').map(Number) as [number, number, number];
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new RangeError('invalid datetime');
  }

  // Date 只负责整秒的时区换算，小数部分单独保留，避免截断后三位微秒。
  const date = new Date(`${match[1]}T${match[2]}${match[4]}`);
  if (!Number.isFinite(date.getTime())) throw new RangeError('invalid datetime');
  const fraction = (match[3] ?? '').padEnd(6, '0');
  return `${date.toISOString().slice(0, 19)}${fraction === '000000' ? '' : `.${fraction}`}+00:00`;
}

export const EPOCH_TIME = '1970-01-01T00:00:00+00:00';

/** 接受 Unix 秒、日期或日期时间；未带时区时按 UTC 解释，非法值抛出 RangeError。 */
export function parseTime(value: string): string {
  const input = value.trim();
  if (!input) throw new RangeError('empty datetime');
  if (/^\d+$/.test(input)) return utc(new Date(Number(input) * 1000));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input) ? `${input}T00:00:00` : input.replace(' ', 'T');
  return utc(/(?:Z|[+-]\d{2}:\d{2})$/.test(date) ? date : `${date}+00:00`);
}

/** 数据库固定使用无时区后缀的 UTC 文本，并补齐六位小数以保持时间排序。 */
export function dbTime(value: Moment = new Date()): string {
  const result = utc(value).replace('T', ' ').replace('+00:00', '');
  return result.includes('.') ? result : `${result}.000000`;
}

/** 数据库文本约定为 UTC，恢复时不能按宿主机本地时区解释。 */
export function fromDbTime(value: string): string {
  return utc(`${value.replace(' ', 'T')}Z`);
}

export function optionalTime(value: unknown): string | null {
  return value === null || value === undefined ? null : fromDbTime(String(value));
}

/** HTTP 沿用旧版的 UTC Z 表示；归档和数据库继续使用各自的时间编码。 */
export function apiTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;

  const input = value instanceof Date ? value.toISOString() : String(value);
  return (/(?:Z|[+-]\d{2}:\d{2})$/.test(input) ? utc(input) : fromDbTime(input)).replace('+00:00', 'Z');
}

/** 归档文件名使用 UTC 的紧凑微秒时间串，保留同一秒内多次快照的区分度。 */
export function stamp(value: Moment = new Date()): string {
  const normalized = dbTime(value);
  return `${normalized.slice(0, 10).replaceAll('-', '')}T${normalized.slice(11).replaceAll(':', '').replace('.', '')}Z`;
}

export function epoch(value: Moment): number {
  return Number(epochMicroseconds(value)) / 1_000_000;
}

export function fromEpoch(seconds: number): string {
  return fromMicroseconds(BigInt(Math.round(seconds * 1_000_000)));
}

export function addSeconds(value: Moment, seconds: number): string {
  return fromMicroseconds(epochMicroseconds(value) + BigInt(Math.round(seconds * 1_000_000)));
}

function epochMicroseconds(value: Moment): bigint {
  const normalized = utc(value);
  const fraction = /\.(\d{6})/.exec(normalized)?.[1] ?? '000000';
  // Date.parse 已包含毫秒，只补回其未保留的后三位微秒。
  return BigInt(Date.parse(normalized)) * 1000n + BigInt(fraction.slice(3));
}

function fromMicroseconds(value: bigint): string {
  let milliseconds = value / 1000n,
    remainder = value % 1000n;
  // bigint 除法向零截断；负时间戳需改成向下取整，并将余数归到当前毫秒内。
  if (remainder < 0) {
    milliseconds--;
    remainder += 1000n;
  }

  const normalized = new Date(Number(milliseconds)).toISOString();
  return utc(`${normalized.slice(0, -1)}${String(remainder).padStart(3, '0')}Z`);
}

export const systemClock: Clock = {
  now: () => utc(),
  monotonic: () => performance.now() / 1000,
  sleep: async (seconds, signal) => {
    await delay(Math.max(0, seconds * 1000), undefined, { signal });
  },
};
