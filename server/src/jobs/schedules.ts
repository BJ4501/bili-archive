import { integer } from '../shared/json.js';
import { addSeconds, epoch } from '../shared/time.js';
import { baseTime, DORMANT_RECHECK, nextQualityProbe, refreshInterval } from './policy.js';
import type { JobRequest } from './types.js';

export interface RefreshSchedule {
  target_type: string;
  target_id: string;
  next_run_at: string;
  interval_policy: string;
  last_ok_at: string | null;
}
export interface VideoHeat {
  pubdate: string | null;
  fav_time: string | null;
  remote_status: string;
}
export interface ScheduleDecision {
  request: JobRequest | null;
  next_run_at: string | null;
  policy: string;
}
const JOB_FOR_TARGET: Record<string, string> = {
  danmaku: 'danmaku',
  comment: 'comment',
  meta: 'meta_refresh',
  quality: 'quality_probe',
};
/** 首次抓取走 P2；失效视频保留休眠调度，审核中的元数据按连击数退避。 */
export function decide(schedule: RefreshSchedule, heat: VideoHeat | undefined, now: string): ScheduleDecision {
  if (!heat) return { request: null, next_run_at: null, policy: 'default' };
  const type = JOB_FOR_TARGET[schedule.target_type];
  if (!type) throw new RangeError(`unknown refresh target ${schedule.target_type}`);
  const request: JobRequest = {
    type,
    target: schedule.target_id,
    priority: schedule.last_ok_at === null ? 2 : 3,
    payload: { aid: integer(schedule.target_id) },
  };
  if (schedule.target_type === 'quality')
    return heat.pubdate
      ? { request: { ...request, priority: 3 }, next_run_at: nextQualityProbe(heat.pubdate, now), policy: 'default' }
      : { request: null, next_run_at: null, policy: 'default' };
  let policy = 'default',
    streak = 0;
  if (schedule.target_type === 'meta' && heat.remote_status === 'reviewing') {
    const match = /^reviewing:(\d+)$/.exec(schedule.interval_policy);
    streak = match ? Number(match[1]) + 1 : 0;
    policy = `reviewing:${streak}`;
  }
  const reference = baseTime(heat.pubdate, heat.fav_time) ?? now;
  const interval = refreshInterval(
    schedule.target_type,
    Math.max(0, epoch(now) - epoch(reference)),
    heat.remote_status,
    streak,
  );
  return {
    request: interval === null ? null : request,
    next_run_at: addSeconds(now, interval ?? DORMANT_RECHECK),
    policy,
  };
}
