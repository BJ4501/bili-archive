import type { MediaTrack, PageInfo } from '@/api/types';
import { codecLabel, qualityLabel } from '@/shared/model/video';

export interface PageGroup {
  page_no: number;
  current: PageInfo | null;
  previous: PageInfo[];
}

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

export function trackSummary(tracks: MediaTrack[]): string {
  const video = tracks
    .filter((t) => t.kind === 'video')
    .sort((a, b) => b.qn - a.qn || a.codecid - b.codecid)
    .map((t) => `${qualityLabel(t.qn)} ${codecLabel(t.codecid, t.codecs)}`);
  return video.length ? video.join(' / ') : '未下载';
}
