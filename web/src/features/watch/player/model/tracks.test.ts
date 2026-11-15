import { describe, expect, it } from 'vitest';
import type { MediaTrack, PageInfo } from '@/api/types';
import { groupPages } from '../../model/pages';
import { codecFamily, defaultQuality, qualityOptions, selectPage, versionLabel } from './tracks';

const track = (
  id: number,
  kind: 'video' | 'audio',
  qn: number,
  codecid: number,
  codecs: string | null,
): MediaTrack => ({
  id,
  kind,
  qn,
  codecid,
  codecs,
  width: null,
  height: null,
  size: null,
  is_primary: false,
});

const page = (cid: string, page_no: number, removed_at: string | null = null): PageInfo => ({
  cid,
  page_no,
  part_title: '',
  duration: 4,
  first_seen_at: null,
  removed_at,
  media_tracks: [],
});

describe('qualityOptions', () => {
  const tracks = [
    track(1, 'video', 32, 7, 'avc1.64000D'),
    track(2, 'video', 64, 12, 'hvc1.1.6.L60.90'),
    track(3, 'audio', 30280, 0, 'mp4a.40.2'),
    track(4, 'video', 16, 7, 'avc1.64000D'),
  ];
  const avcOnly = (mime: string) => mime.includes('avc1');

  it('lists video tracks by quality with MPD representation ids and support flags', () => {
    const options = qualityOptions(tracks, avcOnly);
    expect(options.map((o) => [o.id, o.label, o.family, o.supported])).toEqual([
      ['2', '720P HEVC', 'hvc1', false],
      ['1', '480P AVC', 'avc1', true],
      ['4', '360P AVC', 'avc1', true],
    ]);
    expect(defaultQuality(options)?.id).toBe('1');
    expect(defaultQuality(qualityOptions(tracks, () => false))).toBeNull();
    expect(qualityOptions([track(5, 'video', 80, 7, null)], () => false)[0]?.supported).toBe(true);
  });

  it('derives codec families like the MPD adaptation sets', () => {
    expect(codecFamily('avc1.64000D')).toBe('avc1');
    expect(codecFamily(null)).toBe('');
  });
});

describe('selectPage', () => {
  const groups = groupPages([page('11', 1), page('10', 1, '2026-10-01T00:00:00Z'), page('20', 2)]);

  it('picks the page by p and the version by cid', () => {
    expect(selectPage(groups, '2', undefined)?.page.cid).toBe('20');
    expect(selectPage(groups, '1', '10')?.page.cid).toBe('10');
    expect(selectPage(groups, '1', '20')?.page.cid).toBe('11');
    expect(selectPage(groups, '9', undefined)?.page.cid).toBe('11');
    expect(selectPage([], '1', undefined)).toBeNull();
  });

  it('finds the page by cid alone', () => {
    expect(selectPage(groups, undefined, '20')?.page.cid).toBe('20');
    expect(selectPage(groups, undefined, '10')?.page.cid).toBe('10');
    expect(selectPage(groups, undefined, '99')?.page.cid).toBe('11');
  });

  it('labels removed versions as offline', () => {
    const group = groups[0]!;
    expect(versionLabel(group.current!, group)).toBe('当前版本 cid 11');
    expect(versionLabel(group.previous[0]!, group)).toBe('旧版本 cid 10（已下线）');
  });
});
