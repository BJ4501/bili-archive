import { describe, expect, it } from 'vitest';
import type { MediaTrack, PageInfo } from '@/api/types';
import { groupPages, trackSummary } from './pages';

const page = (cid: string, page_no: number, removed_at: string | null = null): PageInfo => ({
  cid,
  page_no,
  part_title: '',
  duration: 4,
  first_seen_at: null,
  removed_at,
  media_tracks: [],
});

const track = (kind: 'video' | 'audio', qn: number, codecid: number): MediaTrack => ({
  id: qn + codecid,
  kind,
  qn,
  codecid,
  codecs: null,
  width: null,
  height: null,
  size: null,
  is_primary: false,
});

describe('groupPages', () => {
  it('groups replaced cids under their page number', () => {
    const groups = groupPages([page('3', 2), page('1', 1), page('0', 1, '2026-10-20T00:00:00Z')]);
    expect(groups.map((g) => [g.page_no, g.current?.cid, g.previous.map((p) => p.cid)])).toEqual([
      [1, '1', ['0']],
      [2, '3', []],
    ]);
  });

  it('keeps a page whose only cid was removed', () => {
    expect(groupPages([page('5', 1, '2026-10-20T00:00:00Z')])[0]).toMatchObject({ current: null });
  });
});

describe('trackSummary', () => {
  it('lists video tracks best first', () => {
    expect(trackSummary([track('audio', 30280, 0), track('video', 32, 7), track('video', 64, 12)])).toBe(
      '720P HEVC / 480P AVC',
    );
    expect(trackSummary([])).toBe('未下载');
  });
});
