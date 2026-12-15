import type { SubscriptionKind } from '@/api/types';
export { toLocalInput } from '@/shared/lib/format';

export const KIND_LABELS: Record<SubscriptionKind, string> = {
  uploader: 'UP 主投稿',
  season: '合集',
  series: '系列',
};

type Source = { kind: SubscriptionKind; mid: string; remote: string };
const validId = (value = '') => /^[1-9]\d{0,18}$/.test(value);

export function subscriptionSource(value: string): Source | null {
  const input = value.trim();
  if (validId(input)) return { kind: 'uploader', mid: input, remote: '0' };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input);
  } catch {
    return null;
  }
  const [mid, ...parts] = url.pathname.split('/').filter(Boolean);
  if (url.hostname !== 'space.bilibili.com' || !mid || !validId(mid)) return null;
  const path = parts.join('/');
  if (['', 'video', 'upload', 'upload/video'].includes(path)) return { kind: 'uploader', mid, remote: '0' };
  if (parts[0] === 'lists' && parts.length === 2) {
    const kind = url.searchParams.get('type');
    const remote = parts[1];
    if ((kind === 'season' || kind === 'series') && remote && validId(remote)) return { kind, mid, remote };
  }
  const remote = url.searchParams.get('sid');
  if (remote && validId(remote)) {
    if (path === 'channel/collectiondetail') return { kind: 'season', mid, remote };
    if (path === 'channel/seriesdetail') return { kind: 'series', mid, remote };
  }
  return null;
}
