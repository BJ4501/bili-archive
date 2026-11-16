import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type Application } from '../../src/app/create-app.js';
import { loadSettings } from '../../src/config/settings.js';
import { bv2av } from '../../src/integrations/bilibili/identity.js';
import { object, parseJson, stringifyJson, type JsonObject } from '../../src/shared/json.js';
import { addSeconds, systemClock } from '../../src/shared/time.js';
import { temporaryDirectory } from '../support/fixtures.js';

const bvid = 'BV17x411w7KC',
  aid = bv2av(bvid),
  cid = 9223372036854775800n;
const applications: Application[] = [];
afterEach(async () => {
  for (const app of applications.splice(0)) await app.close();
});
async function setup() {
  const root = await temporaryDirectory(),
    dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  let now = '2026-10-21T01:02:03.456789+00:00';
  const settings = loadSettings(
    { APP_SECRET_KEY: 'synthetic-library-key', ADMIN_PASSWORD: 'fixture-password' },
    { config_dir: root, data_dir: join(root, 'data'), rate_limit_rps: 1000000 },
  );
  const app = await createApp({ settings, dispatcher, clock: { ...systemClock, now: () => now } });
  applications.push(app);
  const api = dispatcher.get('https://api.bilibili.com'),
    json = { headers: { 'content-type': 'application/json' } };
  api
    .intercept({ path: '/x/frontend/finger/spi' })
    .reply(200, { code: 0, data: { b_3: 'fixture3', b_4: 'fixture4' } }, json);
  api
    .intercept({ method: 'POST', path: /^\/bapis\// })
    .reply(200, { code: 0, data: { ticket: 'ticket', created_at: Date.parse(now) / 1000, ttl: 259200 } }, json);
  api.intercept({ path: '/x/web-interface/nav' }).reply(
    200,
    {
      code: 0,
      data: {
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
        },
      },
    },
    json,
  );
  const reply = (path: string | RegExp, data: unknown) =>
    api.intercept({ path }).reply(200, stringifyJson({ code: 0, data }), json);
  const metadata = (data: JsonObject) => {
    reply(/^\/x\/web-interface\/wbi\/view\?/, data);
    reply(`/x/tag/archive/tags?bvid=${bvid}`, [{ tag_name: '归档标签' }]);
  };
  return {
    app,
    api,
    json,
    reply,
    metadata,
    advance: () => {
      now = addSeconds(now, 1);
    },
  };
}
const view = (title = '测试元数据'): JsonObject => ({
  aid,
  bvid,
  title,
  desc: '简介',
  owner: { mid: 123, name: '上传者' },
  duration: 10,
  pubdate: 1792544523,
  stat: { view: 9007199254740995n, like: 1 },
  pages: [{ cid, page: 1, part: '第一分 P', duration: 10 }],
});

describe('metadata and folder synchronization', () => {
  it('writes revisions and lossless archives, updates statistics without duplicating unchanged revisions', async () => {
    const { app, metadata, advance } = await setup();
    metadata(view());
    expect(await app.metadata.refresh(aid, bvid)).toMatchObject({
      fetched: true,
      downloadable: true,
      new_revision: true,
      cids: [cid],
    });
    const detail = app.library.detail(bvid);
    expect(detail).toMatchObject({ title: '测试元数据', archive_status: 'partial', pages: [{ cid: String(cid) }] });
    const revisionDir = join(app.storage.videoDir(bvid), 'revisions');
    const file = (await readdir(revisionDir))[0]!;
    const archive = object(parseJson(await readFile(join(revisionDir, file), 'utf8')));
    expect(object(archive.data).stat).toMatchObject({ view: 9007199254740995n });
    advance();
    metadata(view());
    expect((await app.metadata.refresh(aid, bvid)).new_revision).toBe(false);
    expect(app.library.detail(bvid).revisions).toHaveLength(1);
    expect(app.db.all('SELECT * FROM stat_snapshot')).toHaveLength(2);
    expect(app.db.all('SELECT * FROM refresh_schedule')).toHaveLength(3);
    expect(app.library.list({ q: '归档标签' }).total).toBe(1);
  });
  it('retains removed pages and restores them without resetting first-seen time', async () => {
    const { app, metadata, advance } = await setup();
    metadata(view());
    await app.metadata.refresh(aid, bvid);
    const first = app.library.page(cid)!.first_seen_at;
    advance();
    metadata({ ...view(), pages: [] });
    await app.metadata.refresh(aid, bvid);
    expect(app.library.page(cid)!.removed_at).not.toBeNull();
    advance();
    metadata(view());
    await app.metadata.refresh(aid, bvid);
    expect(app.library.page(cid)).toMatchObject({ first_seen_at: first, removed_at: null });
  });
  it('requires two missing-video observations and never downgrades known metadata to a favorite snapshot', async () => {
    const { app, api, json, metadata, advance } = await setup();
    for (let hit = 1; hit <= 2; hit++) {
      api.intercept({ path: /^\/x\/web-interface\/wbi\/view\?/ }).reply(200, { code: -404 }, json);
      await app.metadata.refresh(aid, bvid, { fallback: { title: '收藏夹标题' } });
      expect(app.library.detail(bvid).archive_status).toBe(hit === 1 ? 'partial' : 'unsalvageable');
      advance();
    }
    metadata(view());
    await app.metadata.refresh(aid, bvid);
    expect(app.library.detail(bvid)).toMatchObject({
      title: '测试元数据',
      remote_status: 'normal',
      remote_status_candidate: null,
    });
    api.intercept({ path: /^\/x\/web-interface\/wbi\/view\?/ }).reply(200, { code: -404 }, json);
    advance();
    await app.metadata.refresh(aid, bvid, { fallback: { title: '不覆盖标题' } });
    expect(app.library.detail(bvid).title).toBe('测试元数据');
  });
  it('synchronizes mixed favorites and preserves unfavorited history without redownloading exclusions', async () => {
    const { app, reply } = await setup();
    const info = { id: 22, mid: 123, title: '测试收藏夹', attr: 0, media_count: 2, mtime: 100 };
    reply('/x/v3/fav/folder/info?media_id=22', info);
    await app.folders.add(22n, true);
    reply('/x/v3/fav/folder/info?media_id=22', info);
    reply(/^\/x\/v3\/fav\/resource\/list\?/, {
      medias: [
        { id: aid, type: 2, bvid, title: '视频', fav_time: 100, attr: 1 },
        { id: 99, type: 12 },
      ],
      has_more: false,
    });
    const synced = await app.folders.sync(22n, true);
    expect(synced).toMatchObject({ added: [aid], other_types: 1, jobs: 1, invalid: [aid] });
    await app.library.remove(bvid, false);
    reply('/x/v3/fav/folder/info?media_id=22', { ...info, media_count: 1, mtime: 101 });
    reply(/^\/x\/v3\/fav\/resource\/list\?/, { medias: [{ id: aid, type: 2, bvid }], has_more: false });
    expect(await app.folders.sync(22n, true)).toMatchObject({ excluded: [aid], removed: [99n], jobs: 0 });
    expect(app.library.list().total).toBe(0);
  });
});
