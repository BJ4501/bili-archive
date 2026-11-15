import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MockAgent } from 'undici';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type Application } from '../../src/app/create-app.js';
import { loadSettings } from '../../src/config/settings.js';
import { bv2av } from '../../src/integrations/bilibili/identity.js';
import { MediaTools } from '../../src/integrations/ffmpeg/tools.js';
import { deriveSegmentBase, verifySegmentBase } from '../../src/integrations/ffmpeg/boxes.js';
import { ByteRateLimiter, RangeFetcher } from '../../src/modules/download/fetcher.js';
import { array, object, parseJson, stringifyJson, type JsonObject } from '../../src/shared/json.js';
import { dbTime, epoch, optionalTime } from '../../src/shared/time.js';
import { temporaryDirectory } from '../support/fixtures.js';

const bvid = 'BV17x411w7KC',
  aid = bv2av(bvid),
  cid = 9007199254740993n,
  tools = new MediaTools();
const applications: Application[] = [];
let movie: Buffer, video: Buffer, audio: Buffer, videoBase: JsonObject, audioBase: JsonObject;
beforeAll(async () => {
  const root = await temporaryDirectory(),
    source = join(root, 'source.mp4'),
    v = join(root, 'video.m4s'),
    a = join(root, 'audio.m4s');
  await promisify(execFile)('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=160x90:r=10:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    source,
  ]);
  await tools.split(source, v, a);
  movie = await readFile(source);
  video = await readFile(v);
  audio = await readFile(a);
  videoBase = await deriveSegmentBase(v);
  audioBase = await deriveSegmentBase(a);
  expect(await verifySegmentBase(v, String(videoBase.initialization), String(videoBase.index_range))).toBe(true);
  expect((await tools.describe(v, 'video')).codecs).toMatch(/^avc1\./);
}, 30000);
afterEach(async () => {
  for (const app of applications.splice(0)) await app.close();
});

async function setup(login = false) {
  const root = await temporaryDirectory(),
    dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  const settings = loadSettings(
    { APP_SECRET_KEY: 'synthetic-download-secret', ADMIN_PASSWORD: 'fixture-password' },
    { config_dir: root, data_dir: join(root, 'data'), rate_limit_rps: 1000000 },
  );
  const app = await createApp({ settings, dispatcher });
  applications.push(app);
  const api = dispatcher.get('https://api.bilibili.com'),
    json = { headers: { 'content-type': 'application/json' } };
  api
    .intercept({ path: '/x/frontend/finger/spi' })
    .reply(200, { code: 0, data: { b_3: 'fixture3', b_4: 'fixture4' } }, json);
  api
    .intercept({ method: 'POST', path: /^\/bapis\// })
    .reply(200, { code: 0, data: { ticket: 'fixture', created_at: Date.now() / 1000, ttl: 259200 } }, json);
  api
    .intercept({ path: '/x/web-interface/nav' })
    .reply(
      200,
      {
        code: 0,
        data: {
          isLogin: true,
          mid: 1,
          uname: 'fixture',
          wbi_img: {
            img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
            sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
          },
        },
      },
      json,
    )
    .persist();
  const reply = (path: string | RegExp, data: JsonObject) =>
    api.intercept({ path }).reply(200, stringifyJson({ code: 0, data }), json);
  if (login) {
    await app.accounts.importCookies('SESSDATA=synthetic; bili_jct=synthetic; DedeUserID=1');
    reply(/^\/x\/web-interface\/wbi\/view\?/, {
      aid,
      bvid,
      title: '下载测试',
      pages: [{ cid, page: 1, part: 'P1', duration: 1 }],
      duration: 1,
    });
    api.intercept({ path: `/x/tag/archive/tags?bvid=${bvid}` }).reply(200, { code: 0, data: [] }, json);
    await app.metadata.refresh(aid, bvid);
    reply(/^\/x\/player\/wbi\/v2\?/, { subtitle: { subtitles: [] } }).persist();
  }
  const cdn = dispatcher.get('https://cdn.example');
  const serve = (path: string, body: Buffer) =>
    cdn.intercept({ path }).reply(206, body, {
      headers: { 'content-range': `bytes 0-${body.length - 1}/${body.length}`, 'content-length': String(body.length) },
    });
  return { app, root, dispatcher, api, reply, cdn, serve };
}
const playurl = (): JsonObject => ({
  quality: 80,
  accept_quality: [80, 64],
  dash: {
    video: [
      {
        id: 80,
        codecid: 7,
        codecs: 'avc1.64000D',
        bandwidth: 100000,
        baseUrl: 'https://cdn.example/video',
        segment_base: videoBase,
      },
    ],
    audio: [
      {
        id: 30280,
        codecid: 0,
        codecs: 'mp4a.40.2',
        bandwidth: 128000,
        baseUrl: 'https://cdn.example/audio',
        segment_base: audioBase,
      },
    ],
  },
});

describe('media transfer and playback', () => {
  it('resumes legacy part files with bounded Range requests', async () => {
    const { app, root, cdn } = await setup(),
      part = join(root, 'resume.part');
    await writeFile(part, 'ab');
    await writeFile(`${part}.json`, '{"total":6,"segment_base":["0-1","2-3"]}');
    cdn
      .intercept({ path: '/resume', headers: { range: 'bytes=2-3' } })
      .reply(206, 'cd', { headers: { 'content-range': 'bytes 2-3/6' } });
    cdn
      .intercept({ path: '/resume', headers: { range: 'bytes=4-5' } })
      .reply(206, 'ef', { headers: { 'content-range': 'bytes 4-5/6' } });
    const fetcher = new RangeFetcher(app.client, new ByteRateLimiter(), 2);
    expect(
      await fetcher.fetch(part, async () => ({
        urls: ['https://cdn.example/resume'],
        size: null,
        segment_base: ['0-1', '2-3'],
      })),
    ).toBe(6);
    expect(await readFile(part, 'utf8')).toBe('abcdef');
  });
  it('discards mismatched part descriptors and refreshes expired URLs', async () => {
    const { app, root, cdn, serve } = await setup(),
      part = join(root, 'changed.part');
    await writeFile(part, 'wrong');
    await writeFile(`${part}.json`, '{"total":6,"segment_base":["0-1","2-3"]}');
    cdn.intercept({ path: '/expired' }).reply(403);
    serve('/fresh', Buffer.from('new'));
    const forced: boolean[] = [];
    expect(
      await app.downloads.fetcher.fetch(part, async (force) => {
        forced.push(force);
        return { urls: [`https://cdn.example/${force ? 'fresh' : 'expired'}`], size: 3, segment_base: ['0-0', '1-2'] };
      }),
    ).toBe(3);
    expect(forced).toContain(true);
    expect(await readFile(part, 'utf8')).toBe('new');
  });
  it('bounds empty responses and refuses downloading without a logged-in Bilibili account', async () => {
    const { app, root, cdn } = await setup();
    cdn
      .intercept({ path: '/empty' })
      .reply(206, '', { headers: { 'content-range': 'bytes 0-2/3' } })
      .persist();
    await expect(
      app.downloads.fetcher.fetch(join(root, 'empty.part'), async () => ({
        urls: ['https://cdn.example/empty'],
        size: 3,
        segment_base: null,
      })),
    ).rejects.toThrow('no download progress');
    await expect(app.downloads.download(aid)).rejects.toThrow('logged-in account');
  });
  it('downloads and validates DASH, serves signed Range and HEAD requests, and revokes access', async () => {
    const { app, reply, serve } = await setup(true);
    reply(/^\/x\/player\/wbi\/playurl\?/, playurl());
    serve('/video', video);
    serve('/audio', audio);
    expect(await app.downloads.download(aid)).toMatchObject({
      pages: { [String(cid)]: 80 },
      new_tracks: 2,
      min_qn: 80,
    });
    expect(app.library.detail(bvid).archive_status).toBe('complete');
    const path = app.storage.trackPath(bvid, 1, cid, 'video', 80, 7);
    expect(await readFile(path)).toEqual(video);
    const archive = object(parseJson(await readFile(app.storage.tracksJsonPath(bvid, 1, cid), 'utf8')));
    expect(archive.cid).toBe(cid);
    expect(stringifyJson(archive)).not.toContain('cdn.example');
    const track = app.db.get("SELECT id FROM media_track WHERE kind='video'")!;
    const token = app.auth.createToken('player', ['us:read']),
      media = `/media/track/${track.id}`;
    const url = `${media}?${app.auth.signer.query(media, token.id)}`;
    expect((await app.http.inject(media)).statusCode).toBe(401);
    const range = await app.http.inject({ url, headers: { range: 'bytes=0-9' } });
    expect(range.statusCode, range.body).toBe(206);
    expect(range.rawPayload).toEqual(video.subarray(0, 10));
    const head = await app.http.inject({ method: 'HEAD', url });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['content-length']).toBe(String(video.length));
    expect((await app.http.inject({ url, headers: { range: `bytes=${video.length + 1}-` } })).statusCode).toBe(416);
    const session = await app.auth.login('fixture-password'),
      headers = { cookie: `ba_session=${session}` };
    const manifest = await app.http.inject({ url: `/api/pages/${cid}/manifest.mpd`, headers });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.body).toContain(`<BaseURL>${media}</BaseURL>`);
    const exported = await app.http.inject({ url: `/media/export/${cid}.mp4`, headers });
    expect(exported.statusCode, exported.body.slice(0, 100)).toBe(200);
    expect(exported.headers['content-disposition']).toContain(`${bvid}_p1_80.mp4`);
    const subtitle = 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n字幕\n';
    await app.storage.writeBytes(app.storage.subtitlePath(bvid, cid, 'zh-CN', 'vtt'), subtitle);
    const subtitles = await app.http.inject({ url: `/api/pages/${cid}/subtitles`, headers });
    expect(subtitles.json()).toEqual([{ lang: 'zh-CN', url: `/api/pages/${cid}/subtitles/zh-CN.vtt` }]);
    expect((await app.http.inject({ url: subtitles.json()[0].url, headers })).body).toBe(subtitle);
    expect((await app.http.inject({ url: `/api/pages/${cid}/subtitles/a.b.vtt`, headers })).statusCode).toBe(422);
    const cover = app.storage.coverPath(bvid, new Date().toISOString());
    await tools.scaleJpeg(path, 640, cover);
    app.db.run('UPDATE video_revision SET cover_path=? WHERE aid=?', [app.storage.relative(cover), aid]);
    const thumbnail = await app.http.inject({ url: `/media/covers/${bvid}?w=320`, headers });
    expect(thumbnail.statusCode, thumbnail.body.slice(0, 100)).toBe(200);
    expect(thumbnail.headers['cache-control']).toBe('private, max-age=86400');
    expect(object(array((await tools.probe(app.storage.coverCachePath(bvid, 320))).streams)[0]).width).toBe(320);
    app.auth.revokeToken(token.id);
    expect((await app.http.inject(url)).statusCode).toBe(401);
    expect((await app.downloads.download(aid)).new_tracks).toBe(0);
  });
  it('converts progressive durl media into indexed fMP4 tracks with both audio and video', async () => {
    const { app, reply, serve } = await setup(true);
    reply(/^\/x\/player\/wbi\/playurl\?/, {
      quality: 80,
      accept_quality: [80],
      durl: [{ order: 1, size: movie.length, length: 1000, url: 'https://cdn.example/progressive' }],
    });
    serve('/progressive', movie);
    expect(await app.downloads.download(aid)).toMatchObject({ pages: { [String(cid)]: 80 }, new_tracks: 2 });
    const tracks = app.db.all('SELECT * FROM media_track');
    expect(tracks).toHaveLength(2);
    for (const track of tracks)
      expect(
        await verifySegmentBase(
          app.storage.resolve(String(track.path)),
          String(track.init_range),
          String(track.index_range),
        ),
      ).toBe(true);
    expect(await tools.duration(app.storage.resolve(String(tracks[0]!.path)))).toBeGreaterThan(0);
  });
  it('rejects corrupt segment ranges without committing media rows', async () => {
    const { app, reply, serve } = await setup(true),
      data = playurl();
    object(array(object(data.dash).video)[0]).segment_base = { initialization: '0-8', index_range: '9-12' };
    reply(/^\/x\/player\/wbi\/playurl\?/, data);
    serve('/video', video);
    await expect(app.downloads.download(aid)).rejects.toThrow('bytes do not match segment_base');
    expect(app.db.all('SELECT * FROM media_track')).toHaveLength(0);
    expect(app.library.detail(bvid).archive_status).toBe('partial');
  });
  it('probes fresh videos, upgrades primary quality and retains older tracks and archive descriptions', async () => {
    const { app, reply, serve } = await setup(true),
      low = playurl(),
      now = new Date();
    app.db.run('UPDATE video SET pubdate=? WHERE aid=?', [dbTime(new Date(now.getTime() - 3600000)), aid]);
    object(array(object(low.dash).video)[0]).id = 64;
    reply(/^\/x\/player\/wbi\/playurl\?/, low);
    serve('/video', video);
    serve('/audio', audio);
    expect((await app.downloads.download(aid)).min_qn).toBe(64);
    const schedule = app.db.get("SELECT * FROM refresh_schedule WHERE target_type='quality'")!;
    expect(epoch(optionalTime(schedule.next_run_at)!) - now.getTime() / 1000).toBeCloseTo(18000, 0);
    reply(/^\/x\/player\/wbi\/playurl\?/, low);
    expect(await app.downloads.betterAvailable(aid)).toBe(false);
    reply(/^\/x\/player\/wbi\/playurl\?/, playurl());
    expect(await app.downloads.betterAvailable(aid)).toBe(true);
    reply(/^\/x\/player\/wbi\/playurl\?/, playurl());
    serve('/video', video);
    expect(await app.downloads.download(aid, { upgrade: true })).toMatchObject({ min_qn: 80, new_tracks: 1 });
    expect(app.db.all('SELECT bili_id,is_primary FROM media_track ORDER BY id')).toEqual([
      { bili_id: 64n, is_primary: 0n },
      { bili_id: 30280n, is_primary: 1n },
      { bili_id: 80n, is_primary: 1n },
    ]);
    const archive = object(parseJson(await readFile(app.storage.tracksJsonPath(bvid, 1, cid), 'utf8')));
    expect(array(archive.tracks).map((track) => object(track).is_primary)).toEqual([false, true, true]);
  });
  it('only downloads the first interactive node and leaves the archive explicitly partial', async () => {
    const { app, api, reply, serve } = await setup(true);
    reply(/^\/x\/web-interface\/wbi\/view\?/, {
      aid,
      bvid,
      title: '交互视频',
      rights: { is_stein_gate: 1 },
      pages: [
        { cid, page: 1, part: '第一节点', duration: 1 },
        { cid: cid + 1n, page: 2, part: '第二节点', duration: 1 },
      ],
    });
    api
      .intercept({ path: `/x/tag/archive/tags?bvid=${bvid}` })
      .reply(200, { code: 0, data: [] }, { headers: { 'content-type': 'application/json' } });
    await app.metadata.refresh(aid, bvid);
    reply(/^\/x\/player\/wbi\/playurl\?/, playurl());
    serve('/video', video);
    serve('/audio', audio);
    expect(await app.downloads.download(aid)).toMatchObject({
      pages: { [String(cid)]: 80 },
      incomplete_reason: 'interactive',
    });
    expect(app.library.detail(bvid)).toMatchObject({ archive_status: 'partial', incomplete_reason: 'interactive' });
    expect(app.db.all('SELECT * FROM media_track WHERE cid=?', [cid + 1n])).toHaveLength(0);
  });
  it('rejects a wrong duration instead of recording incomplete or corrupt media', async () => {
    const { app, reply, serve } = await setup(true);
    app.db.run('UPDATE page SET duration=60 WHERE cid=?', [cid]);
    reply(/^\/x\/player\/wbi\/playurl\?/, playurl());
    serve('/video', video);
    await expect(app.downloads.download(aid)).rejects.toThrow('duration');
    expect(app.db.all('SELECT * FROM media_track')).toHaveLength(0);
  });
});
