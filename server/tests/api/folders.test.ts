import { describe, expect, it } from 'vitest';
import { testApplication } from '../support/application.js';

const folder = { id: 22, mid: 1, title: '测试收藏夹', attr: 0, media_count: 0, mtime: 100 };
const cookie = 'SESSDATA=synthetic-folder-session; bili_jct=synthetic-csrf; DedeUserID=1';

describe('folder synchronization opt-in', () => {
  it.each([undefined, false, true])('adds folders with synchronization opt-in %s', async (monitored) => {
    const { app, api, json, headers } = await testApplication();
    api.intercept({ path: '/x/v3/fav/folder/info?media_id=22' }).reply(200, { code: 0, data: folder }, json);

    const response = await app.http.inject({
      method: 'POST',
      url: '/api/folders',
      headers,
      payload: { media_id: 22, monitored },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().monitored).toBe(monitored === true);
    expect(Boolean(response.json().job)).toBe(monitored === true);
    app.runtime.scheduler.pollFolders(new Date().toISOString());
    expect(app.queue.list()).toHaveLength(monitored === true ? 1 : 0);
    expect(app.folders.monitored()).toHaveLength(monitored === true ? 1 : 0);
    if (monitored)
      expect(app.queue.list()[0]).toMatchObject({ type: 'folder_sync', payload: { media_id: 22, full: true } });
  });

  it('also defaults direct service additions to disabled', async () => {
    const { app, api, json } = await testApplication();
    api.intercept({ path: '/x/v3/fav/folder/info?media_id=22' }).reply(200, { code: 0, data: folder }, json);
    const result = await app.folders.add(22n);
    expect(result.monitored).toBe(false);
    expect(result.job).toBeUndefined();
    expect(app.runtime.scheduler.pollFolders(new Date().toISOString())).toEqual([]);
    expect(app.queue.list()).toHaveLength(0);
  });

  it('keeps discovered folders disabled after login and preserves existing choices on refresh', async () => {
    const { app, api, json, headers } = await testApplication();
    const login = await app.http.inject({ method: 'POST', url: '/api/bili/cookie', headers, payload: { cookie } });
    expect(login.statusCode, login.body).toBe(200);
    expect(login.json().status.logged_in).toBe(true);
    api
      .intercept({ path: '/x/v3/fav/folder/created/list-all?up_mid=1' })
      .reply(200, { code: 0, data: { list: [folder, { ...folder, id: 23, title: '未开启的收藏夹' }] } }, json);
    const listed = await app.http.inject({ url: '/api/folders?remote=true', headers });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().folders).toHaveLength(2);
    expect(listed.json().folders.every((item: { monitored: boolean }) => !item.monitored)).toBe(true);
    expect(app.runtime.scheduler.pollFolders(new Date().toISOString())).toEqual([]);
    expect(app.runtime.worker.tick()).toEqual([]);
    expect(app.queue.list()).toHaveLength(0);

    const enabled = await app.http.inject({
      method: 'PATCH',
      url: '/api/folders/22',
      headers,
      payload: { monitored: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    expect(enabled.json()).toMatchObject({ monitored: true, job: { status: 'queued' } });
    api.intercept({ path: '/x/v3/fav/folder/created/list-all?up_mid=1' }).reply(
      200,
      {
        code: 0,
        data: {
          list: [
            { ...folder, title: '已改名的收藏夹' },
            { ...folder, id: 23, title: '未开启的收藏夹' },
            { ...folder, id: 24, title: '新发现的收藏夹' },
          ],
        },
      },
      json,
    );
    const refreshed = await app.http.inject({ url: '/api/folders?remote=true', headers });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    const choices = Object.fromEntries(
      refreshed.json().folders.map((item: { media_id: number; monitored: boolean }) => [item.media_id, item.monitored]),
    );
    expect(choices).toEqual({ 22: true, 23: false, 24: false });
    app.runtime.scheduler.pollFolders(new Date().toISOString());
    expect(app.queue.list()).toHaveLength(1);
    expect(app.queue.list()[0]).toMatchObject({ type: 'folder_sync', target: '22', payload: { full: true } });
  });

  it('rejects both manual sync modes until the folder is enabled', async () => {
    const { app, api, json, headers } = await testApplication();
    api.intercept({ path: '/x/v3/fav/folder/info?media_id=22' }).reply(200, { code: 0, data: folder }, json);
    await app.folders.add(22n, false);
    for (const full of [false, true]) {
      const response = await app.http.inject({ method: 'POST', url: `/api/folders/22/sync?full=${full}`, headers });
      expect(response.statusCode, response.body).toBe(409);
    }
    expect(app.queue.list()).toHaveLength(0);
    await app.http.inject({ method: 'PATCH', url: '/api/folders/22', headers, payload: { monitored: true } });
    for (const full of [false, true]) {
      const response = await app.http.inject({ method: 'POST', url: `/api/folders/22/sync?full=${full}`, headers });
      expect(response.statusCode, response.body).toBe(202);
    }
    expect(app.queue.list()).toHaveLength(1);
  });

  it('does not execute a queued sync after its folder is disabled and the account logs in', async () => {
    const { app, api, json, headers } = await testApplication();
    let reads = 0;
    api
      .intercept({ path: '/x/v3/fav/folder/info?media_id=22' })
      .reply(
        200,
        () => {
          reads++;
          return { code: 0, data: folder };
        },
        json,
      )
      .persist();
    api
      .intercept({ path: /^\/x\/v3\/fav\/resource\/list\?/ })
      .reply(
        200,
        () => {
          reads++;
          return { code: 0, data: { medias: [], has_more: false } };
        },
        json,
      )
      .persist();
    await app.folders.add(22n, true);
    const job = app.queue.list()[0]!;
    expect(app.accounts.loggedIn).toBe(false);
    expect(job.status).toBe('queued');
    app.folders.patch(22n, { monitored: false });
    const login = await app.http.inject({ method: 'POST', url: '/api/bili/cookie', headers, payload: { cookie } });
    expect(login.statusCode, login.body).toBe(200);
    expect(login.json().status.logged_in).toBe(true);
    reads = 0;
    expect(app.runtime.worker.tick().map((item) => item.id)).toEqual([job.id]);
    await app.runtime.worker.waitIdle();
    expect(app.queue.get(job.id)?.status).toBe('succeeded');
    expect(reads).toBe(0);
    expect(app.db.get('SELECT last_synced_at FROM favorite_folder WHERE media_id=22')?.last_synced_at).toBeNull();
    expect(await app.folders.sync(22n, true)).toMatchObject({ skipped: true, pages: 0, jobs: 0 });
    expect(reads).toBe(0);
    expect(app.queue.list()).toHaveLength(1);
  });

  it('supports since on POST/PATCH, inherits global on null, rejects bad time, and enqueues only on expansion', async () => {
    const { app, api, json, headers } = await testApplication();
    api.intercept({ path: '/x/v3/fav/folder/info?media_id=22' }).reply(200, { code: 0, data: folder }, json);

    const created = await app.http.inject({
      method: 'POST',
      url: '/api/folders',
      headers,
      payload: { media_id: 22, monitored: true, since: '2026-11-01T00:00:00Z' },
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({
      since: '2026-11-01T00:00:00Z',
      effective_since: '2026-11-01T00:00:00Z',
      archived_items: 0,
    });

    // 模拟已完成一次同步，水位落在 2026-11-01。
    app.db.run(
      "UPDATE favorite_folder SET last_synced_at='2026-11-02 00:00:00.000000', synced_since='2026-11-01 00:00:00.000000' WHERE media_id=22",
    );
    app.db.run('DELETE FROM job');

    // 非法时间返回 422。
    const bad = await app.http.inject({
      method: 'PATCH',
      url: '/api/folders/22',
      headers,
      payload: { since: 'not-a-date' },
    });
    expect(bad.statusCode, bad.body).toBe(422);

    // 后移起点（缩小范围）不排新任务。
    const narrowed = await app.http.inject({
      method: 'PATCH',
      url: '/api/folders/22',
      headers,
      payload: { since: '2026-11-15T00:00:00Z' },
    });
    expect(narrowed.statusCode, narrowed.body).toBe(200);
    expect(narrowed.json().since).toBe('2026-11-15T00:00:00Z');
    expect(narrowed.json().job).toBeUndefined();
    expect(app.queue.list()).toHaveLength(0);

    // 前移起点（早于 synced_since）自动排入同步任务。
    const expanded = await app.http.inject({
      method: 'PATCH',
      url: '/api/folders/22',
      headers,
      payload: { since: '2026-10-01T00:00:00Z' },
    });
    expect(expanded.statusCode, expanded.body).toBe(200);
    expect(expanded.json().job).toMatchObject({ status: 'queued' });
    expect(app.queue.list()).toHaveLength(1);

    // since: null 恢复跟随全局默认值；全局前移时自动为继承全局的收藏夹补排同步。
    await app.http.inject({
      method: 'PUT',
      url: '/api/settings',
      headers,
      payload: { favorite_since: '2026-11-20T00:00:00Z' },
    });
    app.db.run('DELETE FROM job');

    const inherited = await app.http.inject({
      method: 'PATCH',
      url: '/api/folders/22',
      headers,
      payload: { since: null },
    });
    expect(inherited.statusCode, inherited.body).toBe(200);
    expect(inherited.json()).toMatchObject({
      since: null,
      effective_since: '2026-11-20T00:00:00Z',
    });
    expect(inherited.json().job).toBeUndefined();

    const movedGlobal = await app.http.inject({
      method: 'PUT',
      url: '/api/settings',
      headers,
      payload: { favorite_since: '2026-09-01T00:00:00Z' },
    });
    expect(movedGlobal.statusCode, movedGlobal.body).toBe(200);
    expect(app.queue.list()).toHaveLength(1);
    expect(app.queue.list()[0]).toMatchObject({ type: 'folder_sync', target: '22' });
  });
});
