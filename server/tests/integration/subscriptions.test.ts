import { describe, expect, it } from 'vitest';
import { av2bv } from '../../src/integrations/bilibili/identity.js';
import { parseSpaceTarget } from '../../src/integrations/bilibili/space.js';
import { DownloadRepository } from '../../src/modules/download/repository.js';
import { stringifyJson } from '../../src/shared/json.js';
import { epoch, systemClock } from '../../src/shared/time.js';
import { testApplication } from '../support/application.js';

const now = '2026-11-25T00:00:00.000000+00:00';
const at = (day: number) => Math.floor(epoch(`2026-11-${String(day).padStart(2, '0')}T00:00:00+00:00`));
const item = (aid: number, day: number) => ({ aid, bvid: av2bv(BigInt(aid)), title: `视频${aid}`, pubdate: at(day) });
const since = '2026-11-10T00:00:00Z';

async function setup() {
  let time = now;
  const base = await testApplication(false, { ...systemClock, now: () => time });
  const { api, json } = base;
  const reply = (path: string | RegExp, data: unknown) =>
    api.intercept({ path }).reply(200, stringifyJson({ code: 0, data }), json);

  const card = () => reply('/x/web-interface/card?mid=7', { card: { mid: '7', name: '测试 UP' } });
  // 投稿接口用 created 表示发布时间，count 大于已返回数量时表示还有下一页。
  const uploads = (page: number, videos: ReturnType<typeof item>[], count = videos.length) =>
    reply(new RegExp(`^/x/space/wbi/arc/search\\?(?=.*\\bpn=${page}\\b)`), {
      list: { vlist: videos.map(({ pubdate, ...video }) => ({ ...video, created: pubdate, length: '1:02', mid: 7 })) },
      page: { count },
    });
  const season = (page: number, videos: ReturnType<typeof item>[], total = videos.length) =>
    reply(new RegExp(`^/x/polymer/web-space/seasons_archives_list\\?(?=.*\\bpage_num=${page}\\b)`), {
      archives: videos,
      meta: { title: '测试合集', total },
      page: { total },
    });
  const rescued = () =>
    base.app.queue
      .list()
      .filter((job) => job.type === 'rescue')
      .map((job) => Number(job.target))
      .sort((a, b) => a - b);
  // 签名密钥按天缓存，跨日后客户端会再请求一次 nav。
  const advance = (next: string) => {
    time = next;
    reply('/x/web-interface/nav', {
      wbi_img: {
        img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
        sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
      },
    });
  };
  return { ...base, reply, card, uploads, season, rescued, advance };
}

describe('space link parsing', () => {
  it.each([
    ['7', 'uploader', 0n],
    ['https://space.bilibili.com/7?spm_id_from=333', 'uploader', 0n],
    ['space.bilibili.com/7/upload/video', 'uploader', 0n],
    ['https://space.bilibili.com/7/lists/42?type=season', 'season', 42n],
    ['https://space.bilibili.com/7/lists/43?type=series', 'series', 43n],
    ['https://space.bilibili.com/7/channel/collectiondetail?sid=44', 'season', 44n],
    ['https://space.bilibili.com/7/channel/seriesdetail?sid=45', 'series', 45n],
  ] as const)('accepts %s', (input, kind, remote_id) => {
    expect(parseSpaceTarget(input)).toEqual({ kind, mid: 7n, remote_id });
  });

  it.each([
    '',
    '0',
    'abc',
    'https://www.bilibili.com/video/BV17x411w7KC',
    'https://space.bilibili.com/7/favlist?fid=1',
    'https://space.bilibili.com/7/lists/42',
  ])('rejects %s', (input) => {
    expect(parseSpaceTarget(input)).toBeNull();
  });
});

describe('subscriptions', () => {
  it('archives only videos published since the start time and then continues incrementally', async () => {
    const { app, headers, card, uploads, rescued, advance } = await setup();
    card();
    const created = await app.http.inject({
      method: 'POST',
      url: '/api/subscriptions',
      headers,
      payload: { input: 'https://space.bilibili.com/7', since },
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({ kind: 'uploader', title: '测试 UP', monitored: true, items: 0 });
    expect(app.queue.list().map((job) => job.type)).toEqual(['subscription_sync']);

    // 第一页全部晚于起点时继续翻页，读到早于起点的条目后停止。
    uploads(1, [item(105, 20), item(104, 15)], 90);
    uploads(2, [item(103, 12), item(102, 9)], 90);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ pages: 2, jobs: 3, added: [105n, 104n, 103n] });
    expect(rescued()).toEqual([103, 104, 105]);
    expect(app.library.video(102n)).toBeUndefined();

    // 已完成过一次扫描后，遇到已知条目即停止。
    advance('2026-11-26T00:00:00.000000+00:00');
    uploads(1, [item(106, 25), item(105, 20)], 90);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ pages: 1, added: [106n] });

    // 提前起点后重新扫描到新的起点，不能停在已知条目上。
    const patched = await app.http.inject({
      method: 'PATCH',
      url: '/api/subscriptions/1',
      headers,
      payload: { since: '2026-11-08' },
    });
    expect(patched.json()).toMatchObject({ since: '2026-11-08T00:00:00Z', last_synced_at: null });
    uploads(1, [item(106, 25), item(105, 20)], 90);
    uploads(2, [item(102, 9), item(101, 5)], 90);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ pages: 2, added: [102n] });
  });

  it('scans whole collections because their order is not chronological', async () => {
    const { app, reply, season, rescued, advance } = await setup();
    reply(/^\/x\/polymer\/web-space\/seasons_archives_list\?/, { archives: [], meta: {}, page: { total: 0 } });
    await expect(app.subscriptions.add('https://space.bilibili.com/7/lists/42?type=season')).rejects.toMatchObject({
      kind: 'not_found',
    });
    season(1, [item(201, 1)]);
    await app.subscriptions.add('https://space.bilibili.com/7/lists/42?type=season', { since });

    season(1, [item(201, 1), item(202, 11)], 31);
    season(2, [item(203, 21)], 31);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ pages: 2, added: [202n, 203n] });
    expect(rescued()).toEqual([202, 203]);

    // 条目总数和首页均无变化时只请求一页；手动同步和次日仍完整扫描。
    season(1, [item(201, 1), item(202, 11)], 31);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ skipped: true, pages: 1, jobs: 0 });
    season(1, [item(201, 1), item(202, 11)], 31);
    season(2, [item(204, 22)], 31);
    expect(await app.subscriptions.sync(1n, true)).toMatchObject({ pages: 2, added: [204n] });
    advance('2026-11-27T00:00:00.000000+00:00');
    season(1, [item(201, 1), item(202, 11)], 31);
    season(2, [item(205, 23)], 31);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ skipped: false, added: [205n] });
  });

  it('verifies series ownership and rejects duplicates, bad input and anonymous access', async () => {
    const { app, headers, reply, card } = await setup();
    reply('/x/series/series?series_id=43', { meta: { name: '别人的系列', mid: 8 } });
    await expect(app.subscriptions.add('https://space.bilibili.com/7/lists/43?type=series')).rejects.toMatchObject({
      kind: 'not_found',
    });

    const post = (payload: object, auth: Record<string, string> = headers) =>
      app.http.inject({ method: 'POST', url: '/api/subscriptions', headers: auth, payload });
    card();
    expect((await post({ input: '7', monitored: false })).statusCode).toBe(201);
    expect((await post({ input: '7' })).statusCode).toBe(409);
    expect((await post({ input: 'nonsense' })).statusCode).toBe(422);
    expect((await post({ input: '8', since: 'yesterday' })).statusCode).toBe(422);
    expect((await post({ input: '7' }, {})).statusCode).toBe(401);
    expect((await app.http.inject({ method: 'POST', url: '/api/subscriptions/1/sync', headers })).statusCode).toBe(409);
    expect((await app.http.inject({ method: 'DELETE', url: '/api/subscriptions/9', headers })).statusCode).toBe(404);
    expect(app.queue.list()).toEqual([]);
    expect(app.runtime.scheduler.pollSubscriptions(now)).toEqual([]);
  });

  it('applies source settings, respects exclusions and keeps videos after removal', async () => {
    const { app, headers, card, uploads, rescued } = await setup();
    card();
    await app.subscriptions.add('7', { since, quality_policy: 'max:720p' });
    expect(app.runtime.scheduler.pollSubscriptions(now)).toEqual([]);
    uploads(1, [item(301, 11)]);
    await app.subscriptions.sync(1n);
    expect(new DownloadRepository(app.db).load(301n)!.policies).toEqual(['max:720p']);

    const bvid = av2bv(301n);
    expect(app.library.detail(bvid).subscriptions).toEqual([{ id: 1n, kind: 'uploader', title: '测试 UP' }]);
    expect(app.library.list({ subscription: '1' }).total).toBe(1);
    expect(app.library.list({ subscription: '2' }).total).toBe(0);

    expect(app.library.pendingComments()).toEqual([]);
    expect(app.subscriptions.patch(1n, { full_comment_mode: true }).full_comment_jobs).toBe(1);
    expect(app.library.pendingComments(undefined, [301n])).toHaveLength(1);
    expect(app.library.pendingComments(22n)).toEqual([]);

    await app.library.remove(bvid, false);
    expect(app.queue.list().filter((job) => job.type === 'subscription_sync' && job.status === 'queued')).toHaveLength(
      1,
    );
    uploads(1, [item(301, 11)]);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ added: [], jobs: 0 });
    expect(app.library.video(301n)).toBeUndefined();
    // 解除排除后因仍在监控中的订阅内而重新抢救。
    expect(app.library.restore(301n).rescue_job).not.toBeNull();
    expect(rescued()).toContain(301);

    uploads(1, [item(302, 12), item(301, 11)]);
    expect(await app.subscriptions.sync(1n)).toMatchObject({ added: [302n] });
    const removed = await app.http.inject({ method: 'DELETE', url: '/api/subscriptions/1', headers });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(app.library.video(302n)).toBeDefined();
    expect(app.db.all('SELECT * FROM subscription_item')).toEqual([]);
    expect(app.queue.list().filter((job) => job.type === 'subscription_sync' && job.status === 'queued')).toEqual([]);
    await expect(app.subscriptions.sync(1n)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps the sync watermark untouched when a later page fails', async () => {
    const { app, card, uploads, api, json } = await setup();
    card();
    await app.subscriptions.add('7', { since });
    uploads(1, [item(401, 20)], 60);
    api.intercept({ path: /^\/x\/space\/wbi\/arc\/search\?/ }).reply(200, { code: -799, message: 'busy' }, json);
    await expect(app.subscriptions.sync(1n)).rejects.toThrow();
    expect(app.db.get('SELECT last_synced_at FROM subscription')!.last_synced_at).toBeNull();
    expect(app.db.all('SELECT * FROM subscription_item')).toEqual([]);
  });
});
