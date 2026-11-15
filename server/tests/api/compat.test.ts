import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeSegment } from '../../src/integrations/bilibili/danmaku.js';
import { DanmakuRepository } from '../../src/modules/danmaku/repository.js';
import { highlights } from '../../src/modules/search/service.js';
import { array, object, parseJson, text } from '../../src/shared/json.js';
import { testApplication } from '../support/application.js';

const bvid = 'BV1ASnE65EWM',
  cid = 9007199254740994n,
  aid = 9007199254740993n;
describe('userscript compatibility and search', () => {
  it('separates missing credentials, wrong scopes and invalid requests while retaining Bilibili envelopes', async () => {
    const { app, headers } = await testApplication(true),
      path = `/compat/lookup?bvid=${bvid}`;
    expect((await app.http.inject(path)).json()).toMatchObject({ code: -101, ttl: 1, data: null });
    const enqueue = app.auth.createToken('enqueue', ['us:enqueue']);
    expect(
      (await app.http.inject({ url: path, headers: { authorization: `Bearer ${enqueue.token}` } })).json(),
    ).toEqual({ code: -403, message: 'us:read required', ttl: 1, data: null });
    expect((await app.http.inject({ url: '/compat/lookup?bvid=invalid', headers })).json()).toEqual({
      code: -400,
      message: 'invalid bvid',
      ttl: 1,
      data: null,
    });
    const missing = await app.http.inject({ url: '/compat/playurl', headers });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().message).toBe('invalid request');
    const first = await app.http.inject({
      method: 'POST',
      url: `/compat/enqueue?bvid=${bvid}`,
      headers: { authorization: `Bearer ${enqueue.token}` },
    });
    const again = await app.http.inject({
      method: 'POST',
      url: `/compat/enqueue?bvid=${bvid}`,
      headers: { authorization: `Bearer ${enqueue.token}`, 'content-type': 'application/json' },
    });
    expect(first.statusCode, first.body).toBe(202);
    expect(again.statusCode, again.body).toBe(202);
    expect(again.json().data).toMatchObject({ id: first.json().data.id, created: false });
    expect(
      (
        await app.http.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'content-type': 'application/json' },
        })
      ).statusCode,
    ).toBe(422);
  });
  it('signs direct media URLs for the calling token, supports Range, and rejects them after revocation', async () => {
    const { app, headers } = await testApplication(true),
      token = app.auth.createToken('read', ['us:read']);
    app.values.update({ public_base_url: 'https://archive.example' });
    const url = `/compat/playurl?bvid=${bvid}&cid=${cid}&mode=direct`;
    expect((await app.http.inject({ url, headers })).statusCode).toBe(400);
    const result = await app.http.inject({ url, headers: { authorization: `Bearer ${token.token}` } });
    expect(result.statusCode, result.body).toBe(200);
    const trackUrl = new URL(result.json().data.dash.video[0].baseUrl);
    expect(trackUrl.origin).toBe('https://archive.example');
    expect(trackUrl.searchParams.get('tid')).toBe(String(token.id));
    const track = app.db.get('SELECT path FROM media_track WHERE id=18')!;
    await app.storage.writeBytes(app.storage.resolve(text(track.path)), 'movie bytes');
    const media = `${trackUrl.pathname}${trackUrl.search}`;
    const range = await app.http.inject({ url: media, headers: { range: 'bytes=0-3' } });
    expect(range.statusCode).toBe(206);
    expect(range.body).toBe('movi');
    app.auth.revokeToken(token.id);
    expect((await app.http.inject(media)).statusCode).toBe(401);
  });
  it('encodes stored large danmaku IDs and terminates beyond the final segment with 304', async () => {
    const { app, headers } = await testApplication(true);
    const segment = await app.http.inject({ url: `/compat/dm/seg.so?oid=${cid}&pid=${aid}&segment_index=1`, headers });
    expect(segment.statusCode).toBe(200);
    expect(object(array(decodeSegment(segment.rawPayload).elems)[0])).toMatchObject({
      id: '9007199254740996',
      progress: 1500,
    });
    expect((await app.http.inject({ url: `/compat/dm/seg.so?oid=${aid}&segment_index=2`, headers })).statusCode).toBe(
      304,
    );
    expect(
      (await app.http.inject({ url: `/compat/dm/seg.so?oid=${cid}&pid=1&segment_index=1`, headers })).statusCode,
    ).toBe(404);
  });
  it('serves raw BCC before VTT conversion and limits script URL replacement to metadata', async () => {
    const { app, headers, root } = await testApplication(true);
    const subtitle = `/compat/subtitle/${cid}/zh-CN.json`;
    await app.storage.writeBytes(
      app.storage.subtitlePath(bvid, cid, 'zh-CN', 'vtt'),
      'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n中文 &amp; text\n',
    );
    expect((await app.http.inject({ url: subtitle, headers })).json().body[0].content).toBe('中文 & text');
    const raw = '{"body":[],"custom":9007199254740993}';
    await app.storage.writeBytes(app.storage.subtitlePath(bvid, cid, 'zh-CN', 'bcc.json'), raw);
    expect((await app.http.inject({ url: subtitle, headers })).body).toBe(raw);
    const path = join(root, 'fixture.user.js');
    await app.storage.writeBytes(
      path,
      '// ==UserScript==\n// @downloadURL __BA_BASE_URL__/userscript/bili-archive.user.js\n// ==/UserScript==\nconst original = "__BA_BASE_URL__";',
    );
    app.settings.userscript_path = path;
    app.values.update({ public_base_url: 'https://archive.example' });
    const script = await app.http.inject('/userscript/bili-archive.user.js');
    expect(script.statusCode).toBe(200);
    expect(script.body).toContain('https://archive.example/userscript');
    expect(script.body).toContain('const original = "__BA_BASE_URL__";');
    expect((await app.http.inject({ method: 'HEAD', url: '/userscript/bili-archive.user.js' })).body).toBe('');
  });
  it('uses literal short queries, caps total counts, and reports code point highlights', async () => {
    const { app, headers } = await testApplication(true),
      repository = new DanmakuRepository(app.db);
    const rows = Array.from({ length: 1005 }, (_, index) => ({
      dmid: BigInt(index + 1),
      progress_ms: index,
      mode: 1,
      fontsize: 25,
      color: 16777215,
      ctime: '2026-10-21T00:00:00Z',
      mid_hash: null,
      content: index ? 'needle' : 'literal %_/',
      pool: 0,
      weight: 0,
      attr: 0,
    }));
    repository.merge(cid, rows, 'seg', '2026-10-21T00:00:00Z');
    const result = await app.http.inject({ url: '/api/search?q=needle&type=danmaku&page_size=100', headers });
    expect(object(parseJson(result.body))).toMatchObject({ total: 1000, total_capped: true });
    expect(result.json().items).toHaveLength(100);
    expect((await app.http.inject({ url: '/api/search?q=%25_&type=danmaku', headers })).json().total).toBe(1);
    expect(highlights('😀𐐀Ab𐐀', '𐐨')).toEqual([
      [1, 2],
      [4, 5],
    ]);
    expect(highlights('İi', 'i')).toEqual([[1, 2]]);
    expect(highlights('aaaa', 'aa')).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });
});
