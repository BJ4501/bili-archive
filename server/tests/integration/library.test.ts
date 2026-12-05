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

  it('stops paginating past since, defers older favorites, and backfills when since moves earlier', async () => {
    const { app, reply } = await setup();
    const tNov = 1762300800; // 2025-11-05T00:00:00Z
    const tOct = 1759622400; // 2025-10-05T00:00:00Z
    const tSep = 1757030400; // 2025-09-05T00:00:00Z
    const info = { id: 30, mid: 123, title: '大收藏夹', attr: 0, media_count: 3, mtime: tNov };

    reply('/x/v3/fav/folder/info?media_id=30', info);
    await app.folders.add(30n, true, '2025-10-20T00:00:00Z');

    // 首次全量同步：第 1 页出现早于起点条目后停止翻页，不请求第 2 页，改用 ids 校准成员。
    reply('/x/v3/fav/folder/info?media_id=30', info);
    reply(/\/x\/v3\/fav\/resource\/list\?.*pn=1/, {
      medias: [
        { id: 1001, type: 2, bvid: 'BV1xx411c7mD', title: '新视频', fav_time: tNov, attr: 0 },
        { id: 1002, type: 2, bvid: 'BV1xx411c7mE', title: '十月视频', fav_time: tOct, attr: 0 },
      ],
      has_more: true,
    });
    reply(/^\/x\/v3\/fav\/resource\/ids\?/, [
      { id: 1001, type: 2, bvid: 'BV1xx411c7mD' },
      { id: 1002, type: 2, bvid: 'BV1xx411c7mE' },
      { id: 1003, type: 2, bvid: 'BV1xx411c7mF' },
    ]);

    const first = await app.folders.sync(30n, true);
    expect(first).toMatchObject({
      pages: 1,
      reconciled: true,
      since: '2025-10-20T00:00:00Z',
      added: [1001n],
      deferred: 2,
      jobs: 1,
    });
    expect(app.library.video(1001n)).toBeDefined();
    expect(app.library.video(1002n)).toBeUndefined();
    expect(app.library.video(1003n)).toBeUndefined();
    expect(app.db.get('SELECT synced_since FROM favorite_folder WHERE media_id=30')?.synced_since).toBe(
      '2025-10-20 00:00:00.000000',
    );

    // 前移起点后，即使远端计数与 mtime 未变也进入回填模式，翻页补录 1002，已归档的 1001 不重复入队。
    app.folders.patch(30n, { since: '2025-10-01T00:00:00Z' });
    reply('/x/v3/fav/folder/info?media_id=30', info);
    reply(/\/x\/v3\/fav\/resource\/list\?.*pn=1/, {
      medias: [
        { id: 1001, type: 2, bvid: 'BV1xx411c7mD', title: '新视频', fav_time: tNov, attr: 0 },
        { id: 1002, type: 2, bvid: 'BV1xx411c7mE', title: '十月视频', fav_time: tOct, attr: 0 },
      ],
      has_more: true,
    });
    reply(/\/x\/v3\/fav\/resource\/list\?.*pn=2/, {
      medias: [{ id: 1003, type: 2, bvid: 'BV1xx411c7mF', title: '九月视频', fav_time: tSep, attr: 0 }],
      has_more: false,
    });

    const backfilled = await app.folders.sync(30n, false);
    expect(backfilled).toMatchObject({
      skipped: false,
      pages: 2,
      since: '2025-10-01T00:00:00Z',
      deferred: 1,
      jobs: 1,
    });
    expect(app.library.video(1002n)).toBeDefined();
    expect(app.library.video(1003n)).toBeUndefined();

    // 后移起点（缩小范围）不删除已有视频，已有视频出现失效标记时仍会触发 meta_refresh。
    app.folders.patch(30n, { since: '2025-11-10T00:00:00Z' });
    reply('/x/v3/fav/folder/info?media_id=30', { ...info, mtime: tNov + 1 });
    reply(/\/x\/v3\/fav\/resource\/list\?.*pn=1/, {
      medias: [{ id: 1001, type: 2, bvid: 'BV1xx411c7mD', title: '新视频', fav_time: tNov, attr: 1 }],
      has_more: false,
    });
    const narrowed = await app.folders.sync(30n, false);
    expect(narrowed).toMatchObject({ invalid: [1001n], jobs: 1, deferred: 0 });
    expect(app.queue.list().some((job) => job.type === 'meta_refresh' && job.target === '1001')).toBe(true);
  });

  it('applies global favorite_since only to inheriting folders and respects upgrade watermark', async () => {
    const { app, reply } = await setup();
    const tNov = 1762300800; // 2025-11-05T00:00:00Z
    const infoInherited = { id: 31, mid: 123, title: '跟随全局', attr: 0, media_count: 1, mtime: tNov };
    const infoOverride = { id: 32, mid: 123, title: '显式不限', attr: 0, media_count: 1, mtime: tNov };

    app.values.update({ favorite_since: '2025-12-01T00:00:00Z' });
    reply('/x/v3/fav/folder/info?media_id=31', infoInherited);
    await app.folders.add(31n, true);
    reply('/x/v3/fav/folder/info?media_id=32', infoOverride);
    await app.folders.add(32n, true, '1970-01-01T00:00:00Z');

    reply('/x/v3/fav/folder/info?media_id=31', infoInherited);
    reply(/^\/x\/v3\/fav\/resource\/list\?/, {
      medias: [{ id: 2001, type: 2, bvid: 'BV1xx411c7mG', title: '旧视频', fav_time: tNov, attr: 0 }],
      has_more: false,
    });
    expect(await app.folders.sync(31n, false)).toMatchObject({ deferred: 1, jobs: 0 });

    reply('/x/v3/fav/folder/info?media_id=32', infoOverride);
    reply(/^\/x\/v3\/fav\/resource\/list\?/, {
      medias: [{ id: 2002, type: 2, bvid: 'BV1xx411c7mH', title: '旧视频2', fav_time: tNov, attr: 0 }],
      has_more: false,
    });
    expect(await app.folders.sync(32n, false)).toMatchObject({ deferred: 0, jobs: 1, since: null });

    // 已按不限制同步过（synced_since=1970）时，增量同步在计数与 mtime 未变下直接走快速跳过。
    reply('/x/v3/fav/folder/info?media_id=32', infoOverride);
    expect(await app.folders.sync(32n, false)).toMatchObject({ skipped: true, pages: 0 });
  });

  it('does not advance synced_since when folder since changes mid-scan', async () => {
    const { app, reply } = await setup();
    const tNov = 1762300800;
    const info = { id: 33, mid: 123, title: '并发修改', attr: 0, media_count: 1, mtime: tNov };

    reply('/x/v3/fav/folder/info?media_id=33', info);
    await app.folders.add(33n, true, '2025-11-01T00:00:00Z');

    reply('/x/v3/fav/folder/info?media_id=33', info);
    reply(/\/x\/v3\/fav\/resource\/list\?.*pn=1/, {
      medias: [{ id: 3001, type: 2, bvid: 'BV1xx411c7mJ', title: '视频', fav_time: tNov, attr: 0 }],
      has_more: true,
    });
    reply(/\/x\/v3\/fav\/resource\/list\?.*pn=2/, { medias: [], has_more: false });

    await app.folders.sync(33n, false, async () => {
      app.folders.patch(33n, { since: '2025-10-01T00:00:00Z' });
    });
    expect(app.db.get('SELECT synced_since FROM favorite_folder WHERE media_id=33')?.synced_since).toBeNull();
  });
});
