import type { MediaTrack, PageInfo } from '@/api/types';
import { codecLabel, qualityLabel } from '@/shared/model/video';

/** 同一分 P 编号的版本集合；已全部下线时 current 可以为空。 */
export interface PageGroup {
  page_no: number;
  current: PageInfo | null;
  previous: PageInfo[];
}

/** 按分 P 编号聚合，首个未下线版本作为当前版本，其余保留为历史版本。 */
export function groupPages(pages: PageInfo[]): PageGroup[] {
  const groups = new Map<number, PageGroup>();
  for (const page of [...pages].sort((a, b) => a.page_no - b.page_no)) {
    const group = groups.get(page.page_no) ?? { page_no: page.page_no, current: null, previous: [] };
    if (page.removed_at === null && group.current === null) group.current = page;
    else group.previous.push(page);
    groups.set(page.page_no, group);
  }

  return [...groups.values()];
}

/** 仅汇总已归档视频轨，不将音频轨误作可播放的视频清晰度。 */
export function trackSummary(tracks: MediaTrack[]): string {
  const video = tracks
    .filter((t) => t.kind === 'video')
    .sort((a, b) => b.qn - a.qn || a.codecid - b.codecid)
    .map((t) => `${qualityLabel(t.qn)} ${codecLabel(t.codecid, t.codecs)}`);
  return video.length ? video.join(' / ') : '未下载';
}
