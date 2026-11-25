import { describe, expect, it } from 'vitest';
import type { MediaTrack, PageInfo } from '@/api/types';
import { assFilename, assRequest, assResolution } from './export';
import { DEFAULT_SETTINGS } from './settings';

const track = (patch: Partial<MediaTrack>): MediaTrack => ({
  id: 1,
  kind: 'video',
  qn: 80,
  codecid: 7,
  codecs: null,
  width: 1920,
  height: 1080,
  size: null,
  is_primary: false,
  ...patch,
});
const page = (media_tracks: MediaTrack[]): PageInfo => ({
  cid: '42',
  page_no: 2,
  part_title: '',
  duration: 60,
  first_seen_at: null,
  removed_at: null,
  media_tracks,
});

describe('ASS export request', () => {
  it('prefers the primary video track, then the largest one, then 1080p', () => {
    const small = track({ width: 1280, height: 720 }),
      large = track({ width: 3840, height: 2160 });
    expect(assResolution([large, { ...small, is_primary: true }])).toEqual({ width: 1280, height: 720 });
    expect(assResolution([small, large, track({ kind: 'audio', width: 9999, height: 9999 })])).toEqual({
      width: 3840,
      height: 2160,
    });
    expect(assResolution([track({ width: null, height: null })])).toEqual({ width: 1920, height: 1080 });
  });

  it('maps player settings to request fields', () => {
    const settings = { ...DEFAULT_SETTINGS, showTop: false, fontScale: 1.5, blocked: ['广告'] };
    expect(assRequest(settings, page([]))).toEqual({
      width: 1920,
      height: 1080,
      opacity: 0.9,
      area: 0.5,
      font_scale: 1.5,
      density: 1,
      scroll: true,
      top: false,
      bottom: true,
      blocked: ['广告'],
    });
  });

  it('builds safe file names', () => {
    expect(assFilename('a/b:c*?"<>|\n标题', page([]))).toBe('a_b_c_标题_P2.ass');
    expect(assFilename('..hidden', page([]))).toBe('hidden_P2.ass');
    expect(assFilename('  ', page([]))).toBe('42_P2.ass');
    expect(assFilename('长'.repeat(100), page([]))).toBe(`${'长'.repeat(80)}_P2.ass`);
  });
});
