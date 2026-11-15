import { describe, expect, it } from 'vitest';
import { Playurl, rankUrls, trackDescription } from '../../src/integrations/bilibili/streams.js';
import { ByteRateLimiter, parseContentRange } from '../../src/modules/download/fetcher.js';
import { buildMpd } from '../../src/modules/download/media.js';
import {
  Preferences,
  higherQuality,
  looksLoggedOut,
  policyCap,
  selectTracks,
  strongestPolicy,
} from '../../src/modules/download/selection.js';
import { PlayurlSource, durationOkay, durlAudioId } from '../../src/modules/download/service.js';
import { bccToVtt, safeLanguage, vttToBcc } from '../../src/modules/download/subtitles.js';
import { parseRuntime } from '../../src/config/settings.js';
import { systemClock } from '../../src/shared/time.js';
import type { JsonObject } from '../../src/shared/json.js';

const video = (id: number, codecid = 7): JsonObject => ({
  id,
  codecid,
  codecs: codecid === 7 ? 'avc1.640032' : 'hvc1.1.6.L120.90',
  baseUrl: 'https://upos-example.bilivideo.com/v',
  bandwidth: 1000,
});
const audio = (id = 30280): JsonObject => ({
  id,
  codecid: 0,
  codecs: 'mp4a.40.2',
  baseUrl: 'https://upos-example.bilivideo.com/a',
  bandwidth: 128000,
});
const preferences = (values: JsonObject = {}) => new Preferences(parseRuntime(values));

describe('legacy download policies and media formats', () => {
  it('ranks CDN URLs without persisting account-bound URLs in descriptions', () => {
    const peer = 'https://1.2.3.4:8082/v',
      normal = 'https://cn-example.bilivideo.com/v',
      upos = 'https://upos-example.bilivideo.com/v';
    expect(rankUrls([peer, normal, upos, upos])).toEqual([upos, normal]);
    expect(rankUrls([peer])).toEqual([peer]);
    const playurl = new Playurl({
      quality: 80,
      dash: {
        video: [
          { ...video(80), backup_url: [normal], segment_base: { initialization: '0-914', index_range: '915-1038' } },
        ],
      },
    });
    expect(trackDescription(playurl.video[0]!)).toMatchObject({
      segment_base: { initialization: '0-914', index_range: '915-1038' },
    });
    expect(trackDescription(playurl.video[0]!)).not.toHaveProperty('baseUrl');
    expect(trackDescription(playurl.video[0]!)).not.toHaveProperty('backup_url');
  });
  it('applies folder caps before codec preference and retains lowest available fallback', () => {
    expect(policyCap('max:1080p+')).toBe(112);
    expect(policyCap('max:4K')).toBe(120);
    expect(() => policyCap('max:huge')).toThrow();
    expect(strongestPolicy('max:1080p', [null, 'max:720p'])).toBe('max:720p');
    expect(strongestPolicy('max:1080p', ['max:720p', 'best'])).toBe('best');
    const playurl = new Playurl({ dash: { video: [video(120), video(80, 12), video(80)], audio: [audio()] } });
    expect(selectTracks(playurl, preferences())?.video).toMatchObject({ id: 80, codecid: 7 });
    expect(selectTracks(playurl, preferences({ codec_preference: ['hevc', 'avc'] }))?.video).toMatchObject({
      id: 80,
      codecid: 12,
    });
    expect(selectTracks(playurl, preferences({ quality_policy: 'max:480p' }))?.video.id).toBe(80);
  });
  it('detects guest-only qualities and opts into Dolby and FLAC extras', () => {
    const guest = new Playurl({ quality: 32, accept_quality: [80, 32], dash: { video: [video(32)] } });
    expect(looksLoggedOut(guest, preferences())).toBe(true);
    expect(looksLoggedOut(guest, preferences({ quality_policy: 'max:480p' }))).toBe(false);
    const rich = new Playurl({
      dash: {
        video: [video(80)],
        audio: [audio()],
        dolby: { audio: [{ ...audio(30250), codecs: 'ec-3' }] },
        flac: { audio: { ...audio(30251), codecs: 'fLaC' } },
      },
    });
    expect(selectTracks(rich, preferences())?.tracks).toHaveLength(2);
    expect(selectTracks(rich, preferences({ extra_audio: true }))?.tracks.map((track) => track.id)).toEqual([
      80, 30280, 30250, 30251,
    ]);
    expect(higherQuality([120, 80], 80, preferences())).toBe(false);
  });
  it('refreshes expiring URLs and rejects vanished tracks', async () => {
    let calls = 0;
    const source = new PlayurlSource(async () => {
      calls++;
      return new Playurl({ dash: { video: [{ ...video(80), baseUrl: 'https://cdn.example/v?deadline=1' }] } });
    }, systemClock);
    await source.get();
    await source.get();
    expect(calls).toBe(2);
    await expect(source.track('video:120:7')(true)).rejects.toThrow('no longer offered');
  });
  it('keeps bandwidth, content range and duration boundary rules', () => {
    const limiter = new ByteRateLimiter(1000, { ...systemClock, monotonic: () => 0 });
    expect(limiter.reserve(500)).toBe(0);
    expect(limiter.reserve(1000)).toBe(1);
    expect(parseContentRange('bytes 0-9/100')).toEqual([0, 9, 100]);
    expect(parseContentRange('bytes 0-9/*')).toEqual([0, 9, null]);
    expect(parseContentRange('garbage')).toBeNull();
    expect(durationOkay(61, 60)).toBe(true);
    expect(durationOkay(10, 4)).toBe(false);
    expect(durlAudioId(64000)).toBe(30216);
    expect(durlAudioId(320000)).toBe(30280);
  });
  it('round-trips subtitles as text, retaining empty cues and rejecting unsafe language components', () => {
    const bcc: JsonObject = {
      body: [
        { from: 0.25, to: 1.2, content: 'a <b> & c\nd' },
        { from: 2, to: 3 },
      ],
    };
    const vtt = bccToVtt(bcc);
    expect(vtt).toContain('a &lt;b&gt; &amp; c\nd');
    expect(vttToBcc(vtt, 'zh-CN')).toMatchObject({
      body: [
        { from: 0.25, to: 1.2, content: 'a <b> & c\nd', sid: 1 },
        { content: '', sid: 2 },
      ],
    });
    expect(safeLanguage('../x')).toBe('___x');
    expect(bccToVtt({ body: [{ from: 0.0005, to: 0.0015 }] })).toContain('00:00:00.000 --> 00:00:00.002');
  });
  it('separates video codecs into adaptation sets and escapes manifest data', () => {
    const tracks = [
      { id: 1n, kind: 'video', bandwidth: 1000n, codecs: 'avc1.640032', init_range: '0-20', index_range: '21-30' },
      { id: 2n, kind: 'video', bandwidth: 900n, codecs: 'hvc1.1.6.L120.90', init_range: null, index_range: null },
      { id: 3n, kind: 'audio', bandwidth: 100n, codecs: 'mp4a.40.2', init_range: null, index_range: null },
    ];
    const mpd = buildMpd(tracks, 4, (track) => `/media/track/${track.id}?a=1&b=2`);
    expect(mpd.match(/<AdaptationSet /g)).toHaveLength(3);
    expect(mpd).toContain('mediaPresentationDuration="PT4.000S"');
    expect(mpd).toContain('?a=1&amp;b=2');
    expect(mpd).toContain('<Initialization range="0-20" />');
  });
});
