import type { Unexcluded } from '@/api/admin';

export const unexcludedMessage = (label: string, result: Unexcluded): string =>
  result.rescue_job === null
    ? `已将「${label}」移出不再同步列表；它不在监控收藏夹中，再次收藏后会按普通流程归档`
    : `已将「${label}」移出不再同步列表，并加入抢救队列（任务 #${result.rescue_job}）`;
