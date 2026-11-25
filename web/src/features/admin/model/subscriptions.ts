import type { SubscriptionKind } from '@/api/types';

export const KIND_LABELS: Record<SubscriptionKind, string> = {
  uploader: 'UP 主投稿',
  season: '合集',
  series: '系列',
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** datetime-local 控件使用浏览器本地时间且不带时区；无效时间返回空字符串。 */
export function toLocalInput(value: string | Date | null): string {
  if (value === null) return '';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
