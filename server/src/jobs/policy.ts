import { addSeconds, epoch } from '../shared/time.js';

const DAY = 86400;
export const RETRY_DELAYS = [60, 300, 1800, 7200, 43200] as const;
export const DORMANT_RECHECK = 30 * DAY;

/** attempts 从领取后的 1 开始计数，超过五档退避后返回 null，停止自动重试。 */
export const retryDelay = (attempts: number): number | null => RETRY_DELAYS[attempts - 1] ?? null;

/** 对间隔施加对称比例抖动，避免大量同类任务同时到期；单位为秒。 */
export const jittered = (seconds: number, random = Math.random, fraction = 0.2): number =>
  seconds * (1 + fraction * (2 * random() - 1));

/** 热度从发布时间与最近收藏时间的较晚者算起，重新收藏可提高旧视频刷新频率。 */
export function baseTime(pubdate: string | null, favorite: string | null): string | null {
  if (!pubdate) return favorite;
  return favorite && epoch(favorite) > epoch(pubdate) ? favorite : pubdate;
}

/** 审核中的元数据逐轮退避，其余刷新随热度降频；删除或不可见视频的非元数据刷新返回 null。 */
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

/** 只在发布后 6、24、48 小时探测画质，返回严格晚于当前时间的下一个节点。 */
export function nextQualityProbe(pubdate: string, after: string): string | null {
  return (
    [21600, 86400, 172800]
      .map((seconds) => addSeconds(pubdate, seconds))
      .find((value) => epoch(value) > epoch(after)) ?? null
  );
}
