import { addSeconds, epoch } from '../shared/time.js';

const DAY = 86400;
export const RETRY_DELAYS = [60, 300, 1800, 7200, 43200] as const;
export const DORMANT_RECHECK = 30 * DAY;
export const retryDelay = (attempts: number): number | null => RETRY_DELAYS[attempts - 1] ?? null;
export const jittered = (seconds: number, random = Math.random, fraction = 0.2): number =>
  seconds * (1 + fraction * (2 * random() - 1));
export function baseTime(pubdate: string | null, favorite: string | null): string | null {
  if (!pubdate) return favorite;
  return favorite && epoch(favorite) > epoch(pubdate) ? favorite : pubdate;
}
export function refreshInterval(target: string, age: number, status = 'normal', streak = 0): number | null {
  if (target === 'meta') {
    if (status === 'reviewing') return Math.min(7 * DAY, 21600 * 2 ** Math.max(0, streak));
    if (status !== 'normal') return DORMANT_RECHECK;
  } else if (['deleted', 'invisible'].includes(status)) return null;
  const days =
    age < 7 * DAY
      ? 1
      : age < 30 * DAY
        ? target === 'comment'
          ? 7
          : 3
        : age < 365 * DAY
          ? target === 'comment'
            ? 30
            : 14
          : target === 'comment'
            ? 90
            : 60;
  return days * DAY;
}
export function nextQualityProbe(pubdate: string, after: string): string | null {
  return (
    [21600, 86400, 172800]
      .map((seconds) => addSeconds(pubdate, seconds))
      .find((value) => epoch(value) > epoch(after)) ?? null
  );
}
