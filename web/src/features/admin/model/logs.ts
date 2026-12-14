import type { LogEntry } from '@/api/admin';
import { localToIso } from '@/shared/lib/format';

export const levels = ['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'] as const;
export const ranges = [
  ['', '不限时间'],
  ['15', '近 15 分钟'],
  ['60', '近 1 小时'],
  ['1440', '近 24 小时'],
  ['custom', '自定义时间'],
] as const;
export const limits = ['100', '200', '500', '2000'];
export function levelOf(value: string) {
  const name = value.toUpperCase();
  return name === 'WARN' ? 'WARNING' : name === 'FATAL' ? 'CRITICAL' : name;
}
export function logQuery(params: URLSearchParams) {
  const pick = (key: string, choices: readonly string[], fallback = '') =>
    choices.find((v) => v === params.get(key)) ?? fallback;
  const range = pick(
    'range',
    ranges.map(([value]) => value),
  );
  const date = (key: string) => {
    const raw = params.get(key) ?? '';
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(raw) && localToIso(raw) ? raw : '';
  };
  return {
    level: pick('level', levels, 'DEBUG'),
    exact: pick('exact', levels),
    range,
    limit: pick('limit', limits, '200'),
    from: range === 'custom' ? date('from') : '',
    to: range === 'custom' ? date('to') : '',
    source: params.get('source') ?? '',
    q: params.get('q') ?? '',
  };
}

export function entryLinks(entry: LogEntry) {
  const job = String(entry.extra?.job_id ?? entry.message.match(/\bjob\s+#?(\d+)\b/i)?.[1] ?? '');
  const bv = String(entry.extra?.bvid ?? entry.message.match(/\bBV[a-zA-Z0-9]{10}\b/)?.[0] ?? '');
  return { job: /^[1-9]\d*$/.test(job) ? job : null, bv: /^BV[a-zA-Z0-9]{10}$/.test(bv) ? bv : null };
}
export function filterLogs(items: LogEntry[], filter: ReturnType<typeof logQuery>) {
  const q = filter.q.trim().toLowerCase();
  // 输入只精确到分钟，结束分钟内的记录也应计入。
  const end = filter.to ? Date.parse(filter.to) + 60000 : Infinity;
  const subset = items.filter((row) => {
    if (filter.source && row.logger !== filter.source) return false;
    if (filter.to && Date.parse(row.ts) >= end) return false;
    if (!q) return true;
    return [row.message, row.logger, row.exc, JSON.stringify(row.extra)].some((s) => s?.toLowerCase().includes(q));
  });
  const counts = new Map<string, number>();
  for (const row of subset) {
    const level = levelOf(row.level);
    counts.set(level, (counts.get(level) ?? 0) + 1);
  }
  return {
    rows: filter.exact ? subset.filter((row) => levelOf(row.level) === filter.exact) : subset,
    counts,
    total: subset.length,
  };
}

// 日志没有唯一 ID。同一毫秒内可能重复写入相同内容，按出现次数抵消已有记录。
export function newCount(previous: LogEntry[], current: LogEntry[]) {
  const seen = new Map<string, number>();
  for (const row of previous) {
    const key = JSON.stringify(row);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  let count = 0;
  for (const row of current) {
    const key = JSON.stringify(row);
    const n = seen.get(key) ?? 0;
    if (n) seen.set(key, n - 1);
    else count++;
  }
  return count;
}
