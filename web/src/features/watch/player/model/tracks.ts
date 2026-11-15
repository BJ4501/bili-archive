import type { MediaTrack, PageInfo } from '@/api/types';
import { codecLabel, qualityLabel } from '@/shared/model/video';
import type { PageGroup } from '../../model/pages';

/** 一个归档视频轨对应一个选项；family 用于判断能否在播放中直接切轨。 */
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

/** 优先高 qn，同档按编码和轨道 ID 稳定排序；缺失 codec 时不提前判为不支持。 */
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

/** 取排序后的首个浏览器支持项；没有可用轨道时由播放器显示不可播放状态。 */
export const defaultQuality = (options: QualityOption[]): QualityOption | null =>
  options.find((o) => o.supported) ?? null;

/** 选中的分 P 组及其具体 cid 版本，供列表和播放器保持一致。 */
export interface PageSelection {
  group: PageGroup;
  page: PageInfo;
}

/** 优先按 p 选组；p 为 undefined 时尝试用 cid 定位，均无匹配时选择默认组。 */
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

/** 当前版本优先；分 P 已全部下线时仍提供历史版本供回放。 */
export const pageVersions = (group: PageGroup): PageInfo[] =>
  group.current ? [group.current, ...group.previous] : group.previous;

export function versionLabel(page: PageInfo, group: PageGroup): string {
  const role = page === group.current ? '当前版本' : '旧版本';
  return `${role} cid ${page.cid}${page.removed_at ? '（已下线）' : ''}`;
}
