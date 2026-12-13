import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildE2EApp } from '../../scripts/e2e-server.js';
import { DEMO_PASSWORD, DEMO_SECRET, seedDemo, XSS } from '../../scripts/seed-demo.js';
import { decodeSegment } from '../../src/integrations/bilibili/danmaku.js';
import { array } from '../../src/shared/json.js';

describe('Node demo tools and web/userscript API regressions', () => {
  let root: string,
    app: Awaited<ReturnType<typeof buildE2EApp>>,
    info: Awaited<ReturnType<typeof seedDemo>>,
    cookie: string;
  beforeAll(async () => {
    vi.stubEnv('ADMIN_PASSWORD', DEMO_PASSWORD);
    vi.stubEnv('APP_SECRET_KEY', DEMO_SECRET);
    root = await mkdtemp(join(tmpdir(), 'bili-archive-demo-test-'));
    info = await seedDemo(join(root, 'config'), join(root, 'data'));
    const script = join(root, 'demo.user.js');
    await writeFile(script, '// ==UserScript==\n// @updateURL __BA_BASE_URL__/u.js\n// ==/UserScript==\n');
    app = await buildE2EApp(
      join(root, 'config'),
      join(root, 'data'),
      join(root, 'no-dist'),
      ['https://www.bilibili.com'],
      script,
    );
    const login = await app.http.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: info.password },
    });
    expect(login.statusCode).toBe(200);
    cookie = String(login.headers['set-cookie']).split(';')[0]!;
  }, 120000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.http.inject({ url, headers: { cookie, ...headers } });
  const auth = () => ({ authorization: `Bearer ${info.token}` });

  it('serves the same five videos, changed pages, codecs and revisions', async () => {
    const listing = (await get('/api/videos')).json();
    expect(listing.total).toBe(5);
    expect(listing.items.map((item: { bvid: string }) => item.bvid).sort()).toEqual(Object.values(info.videos).sort());
    expect(listing.items.some((item: { title: string }) => item.title.includes(XSS))).toBe(true);
    const detail = (await get(`/api/videos/${info.videos.main}`)).json();
    expect(detail.pages.find((page: { cid: string }) => page.cid === info.cids.main_p1_old).removed_at).not.toBeNull();
    expect(
      detail.pages
        .find((page: { cid: string }) => page.cid === info.cids.main_p1)
        .media_tracks.map((track: { codecid: number }) => track.codecid)
        .sort(),
    ).toEqual([0, 7, 7, 12].sort());
    expect(detail.revisions).toHaveLength(2);
  });
  it('serves real JPEG covers, byte ranges, DASH manifests and VTT subtitles', async () => {
    for (const video of (await get('/api/videos')).json().items) {
      const cover = await get(`${video.cover}?w=320`);
      expect([cover.statusCode, cover.rawPayload.subarray(0, 2).toString('hex')]).toEqual([200, 'ffd8']);
    }
    const detail = (await get(`/api/videos/${info.videos.main}`)).json();
    const track = detail.pages[1].media_tracks[0];
    const bytes = await get(`/media/track/${track.id}`, { range: 'bytes=0-99' });
    expect([bytes.statusCode, bytes.rawPayload.length, bytes.headers['content-range']]).toEqual([
      206,
      100,
      `bytes 0-99/${track.size}`,
    ]);
    expect((await get(`/api/pages/${info.cids.main_p1}/manifest.mpd`)).body).toContain('hvc1');
    const subtitles = (await get(`/api/pages/${info.cids.main_p1}/subtitles`)).json();
    expect(subtitles.map((item: { lang: string }) => item.lang)).toEqual(['zh-CN']);
    expect((await get(subtitles[0].url)).body).toContain('第一句字幕');
  });
  it('keeps danmaku windows, comment flags, admin data and history charts populated', async () => {
    for (const from of [0, 360, 720])
      expect(
        (await get(`/api/pages/${info.cids.main_p2}/danmaku?from=${from}&to=${from + 360}`)).json().count,
      ).toBeGreaterThan(0);
    const comments = (await get(`/api/videos/${info.videos.main}/comments`)).json();
    expect([comments.items[0].top, comments.next_cursor]).toEqual([true, '20']);
    expect(
      comments.items.some(
        (item: { up_like: boolean; emotes: object }) => item.up_like && Object.keys(item.emotes).length,
      ),
    ).toBe(true);
    expect(
      [...new Set((await get('/api/jobs')).json().items.map((job: { status: string }) => job.status))].sort(),
    ).toEqual(['failed', 'queued', 'succeeded']);
    expect(
      (await get('/api/logs'))
        .json()
        .items.map((entry: { level: string }) => entry.level)
        .sort(),
    ).toEqual(['ERROR', 'INFO', 'WARNING']);
    expect(
      (await get('/api/tokens'))
        .json()
        .items.map((token: { revoked_at: string | null }) => token.revoked_at === null)
        .sort(),
    ).toEqual([false, true, true]);
    const matches = (
      await get('/api/jobs?include_video=true&q=' + encodeURIComponent('多P与换源') + '&page_size=1')
    ).json();
    expect(matches.total).toBe(3);
    expect(matches.items).toMatchObject([{ video_title: '演示视频：多P与换源', video_bvid: info.videos.main }]);
    expect((await get('/api/jobs?q=' + info.videos.main + '&priority=4&status=queued')).json().total).toBe(2);
    expect((await get('/api/folders?remote=false')).json().folders).toHaveLength(2);
    expect((await get(`/api/videos/${info.videos.main}/stats/series`)).json().items.length).toBeGreaterThanOrEqual(10);
    expect((await get('/api/stats/series?metrics=videos')).json().items.length).toBeGreaterThanOrEqual(10);
    expect(
      (await get('/api/jobs?status=queued&priority=4'))
        .json()
        .items.map((job: { type: string }) => job.type)
        .sort(),
    ).toEqual(['comment_full', 'danmaku_history']);
  });
  it('preserves Unicode search results and highlighting offsets', async () => {
    const dm = (await get('/api/search?q=彩虹&type=danmaku')).json().items;
    expect(dm.map((item: { content: string }) => item.content)).toEqual(['彩虹桥打卡 到此一游', '🌈彩虹桥再见']);
    expect(dm[1].highlights).toEqual([[1, 3]]);
    expect(
      (await get('/api/search?q=彩虹&type=comment')).json().items.map((item: { content: string }) => item.content),
    ).toEqual(['彩虹桥下的第一条评论', `彩虹评论${XSS}`]);
  });
  it('serves compatibility metadata, quality choices, protobuf and nested replies', async () => {
    const lookup = (await get(`/compat/lookup?bvid=${info.videos.main}`, auth())).json().data;
    expect(lookup.pages.find((page: { cid: number }) => String(page.cid) === info.cids.main_p1)).toMatchObject({
      has_media: true,
      subtitles: [{ lan: 'zh-CN', lan_doc: '中文（中国）' }],
    });
    const view = (await get(`/compat/view?bvid=${info.videos.main}`, auth())).json().data;
    expect([view.title, view.owner.name, view.pages.map((page: { cid: number }) => String(page.cid))]).toEqual([
      lookup.title,
      '演示UP主',
      [info.cids.main_p1, info.cids.main_p2],
    ]);
    expect(
      (await get(`/compat/playurl?bvid=${info.videos.main}&cid=${info.cids.main_p1}`, auth())).json().data
        .accept_quality,
    ).toEqual([64, 32, 16]);
    for (const index of [1, 2, 3]) {
      const response = await get(
        `/compat/dm/seg.so?oid=${info.cids.main_p2}&pid=${info.aids.main}&segment_index=${index}`,
        auth(),
      );
      expect(array(decodeSegment(response.rawPayload).elems).length).toBeGreaterThan(0);
    }
    expect(
      (await get(`/compat/dm/seg.so?oid=${info.cids.main_p2}&pid=${info.aids.main}&segment_index=4`, auth()))
        .statusCode,
    ).toBe(304);
    const replies = (await get(`/compat/reply/main?oid=${info.aids.main}&mode=3`, auth())).json().data;
    expect([replies.top_replies[0].content.message, replies.replies.length, replies.cursor.all_count]).toEqual([
      '置顶评论：欢迎观看',
      20,
      39,
    ]);
    expect(
      replies.replies
        .find((reply: { rpid: number }) => String(reply.rpid) === info.reply_root)
        .replies.map((reply: { rpid: number }) => reply.rpid),
    ).toEqual([202, 201]);
    expect(
      (await get(`/compat/reply/reply?oid=${info.aids.main}&root=${info.reply_root}`, auth()))
        .json()
        .data.replies.map((reply: { rpid: number }) => reply.rpid),
    ).toEqual([201, 202]);
  });
  it('enforces script scopes and CORS while delivering the install script', async () => {
    const readOnly = { authorization: `Bearer ${info.read_only_token}` };
    expect((await get(`/compat/lookup?bvid=${info.videos.main}`, readOnly)).statusCode).toBe(200);
    expect(
      (
        await app.http.inject({
          method: 'POST',
          url: `/compat/enqueue?bvid=${info.unarchived.bvid}`,
          headers: readOnly,
        })
      ).statusCode,
    ).toBe(403);
    expect((await get(`/compat/lookup?bvid=${info.unarchived.bvid}`, auth())).statusCode).toBe(404);
    const cors = await app.http.inject({
      method: 'OPTIONS',
      url: '/compat/lookup',
      headers: { origin: 'https://www.bilibili.com', 'access-control-request-method': 'GET' },
    });
    expect(cors.headers['access-control-allow-origin']).toBe('https://www.bilibili.com');
    expect((await get('/userscript/bili-archive.user.js', { host: 'testserver' })).body).toContain(
      'http://testserver/u.js',
    );
  });
  it('refuses an existing database and restricts the test credential manifest', async () => {
    const manifest = join(root, 'config', 'seed.json'),
      previous = await readFile(manifest);
    await expect(seedDemo(join(root, 'config'), join(root, 'data'))).rejects.toThrow('already exists');
    expect(await readFile(manifest)).toEqual(previous);
    expect((await stat(manifest)).mode & 0o777).toBe(0o600);
  });
});
