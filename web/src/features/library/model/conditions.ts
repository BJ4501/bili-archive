import { INVALID_STATUSES, archiveLabel, remoteLabel, qualityLabel, CODEC_LABELS } from '@/shared/model/video';
import type { LibraryFilter } from './query';
export const durations = [
  { value: '-300', label: '5 分钟以内' },
  { value: '300-1200', label: '5–20 分钟' },
  { value: '1200-3600', label: '20–60 分钟' },
  { value: '3600-', label: '1 小时以上' },
];
export const durationValue = (f: LibraryFilter) =>
  f.dur_min === null && f.dur_max === null ? '' : (f.dur_min ?? '') + '-' + (f.dur_max ?? '');
export function conditions(f: LibraryFilter, up: string, subscription: string, folder: string) {
  const items: { name: string; value: string; clear: Partial<LibraryFilter> }[] = [];
  if (f.folder !== null) items.push({ name: '收藏夹', value: folder, clear: { folder: null } });
  if (f.q) items.push({ name: '关键词', value: f.q, clear: { q: '' } });
  if (f.up !== null) items.push({ name: 'UP 主', value: up, clear: { up: null } });
  if (f.subscription !== null) items.push({ name: '订阅', value: subscription, clear: { subscription: null } });
  if (f.remote_status.length)
    items.push({
      name: 'B 站状态',
      value:
        f.remote_status.join(',') === INVALID_STATUSES.join(',')
          ? '源站异常'
          : f.remote_status.map(remoteLabel).join('、'),
      clear: { remote_status: [] },
    });
  if (f.archive_status.length)
    items.push({
      name: '归档状态',
      value: f.archive_status.map(archiveLabel).join('、'),
      clear: { archive_status: [] },
    });
  if (f.qn) items.push({ name: '清晰度', value: qualityLabel(f.qn), clear: { qn: null } });
  if (f.codec) items.push({ name: '编码', value: CODEC_LABELS[f.codec] ?? f.codec, clear: { codec: '' } });
  const duration = durationValue(f);
  if (duration)
    items.push({
      name: '时长',
      value: durations.find((item) => item.value === duration)?.label ?? duration + ' 秒',
      clear: { dur_min: null, dur_max: null },
    });
  if (f.fav_from || f.fav_to)
    items.push({
      name: '收藏时间',
      value: (f.fav_from || '不限') + ' 至 ' + (f.fav_to || '不限'),
      clear: { fav_from: '', fav_to: '' },
    });
  return items;
}
