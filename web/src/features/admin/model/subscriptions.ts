import type { SubscriptionKind } from '@/api/types';
export { toLocalInput } from '@/shared/lib/format';

export const KIND_LABELS: Record<SubscriptionKind, string> = {
  uploader: 'UP 主投稿',
  season: '合集',
  series: '系列',
};
