import type { MediaTrack, PageInfo } from '@/api/types';
import { codecLabel, qualityLabel } from '@/shared/model/video';
import type { PageGroup } from '../../model/pages';

export interface QualityOption {
  id: string;
  qn: number;
  codecs: string | null;
  family: string;
  label: string;
  supported: boolean;
}

export type CodecSupport = (mime: string) => boolean;

export const codecFamily = (codecs: string | null): string => (codecs ?? '').split('.')[0] ?? '';

export const videoMime = (codecs: string): string => `video/mp4; codecs="${codecs}"`;

export function qualityOptions(tracks: MediaTrack[], supports: CodecSupport): QualityOption[] {
  return tracks
    .filter((t) => t.kind === 'video')
    .sort((a, b) => b.qn - a.qn || a.codecid - b.codecid || a.id - b.id)
    .map((t) => ({
      id: String(t.id),
      qn: t.qn,
      codecs: t.codecs,
      family: codecFamily(t.codecs),
      label: `${qualityLabel(t.qn)} ${codecLabel(t.codecid, t.codecs)}`,
      supported: t.codecs === null || supports(videoMime(t.codecs)),
    }));
}

export const defaultQuality = (options: QualityOption[]): QualityOption | null =>
  options.find((o) => o.supported) ?? null;

export interface PageSelection {
  group: PageGroup;
  page: PageInfo;
}

export function selectPage(groups: PageGroup[], p: unknown, cid: unknown): PageSelection | null {
  const group =
    groups.find((g) => g.page_no === Number(p)) ??
    (p === undefined ? groups.find((g) => pageVersions(g).some((v) => v.cid === cid)) : undefined) ??
    groups.find((g) => g.current) ??
    groups[0];
  if (!group) return null;
  const versions = pageVersions(group);
  const page = versions.find((v) => v.cid === cid) ?? versions[0];
  return page ? { group, page } : null;
}

export const pageVersions = (group: PageGroup): PageInfo[] =>
  group.current ? [group.current, ...group.previous] : group.previous;

export function versionLabel(page: PageInfo, group: PageGroup): string {
  const role = page === group.current ? '当前版本' : '旧版本';
  return `${role} cid ${page.cid}${page.removed_at ? '（已下线）' : ''}`;
}
