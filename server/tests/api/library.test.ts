import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type Application } from '../../src/app/create-app.js';
import { loadSettings } from '../../src/config/settings.js';
import { Database } from '../../src/infrastructure/database/database.js';
import { bv2av } from '../../src/integrations/bilibili/identity.js';
import { object, parseJson, text, type JsonObject } from '../../src/shared/json.js';
import { copyLegacyArchives, fixtureJson, fixtureText, temporaryDirectory } from '../support/fixtures.js';

const samples = await fixtureJson<Record<string, JsonObject>>('api.json');
const textSamples = await fixtureJson<Record<string, { body: string; content_type: string }>>('api-text.json');
const pkg = object(parseJson(await readFile(new URL('../../package.json', import.meta.url), 'utf8')));
const version = text(pkg.version);
const applications: Application[] = [];
afterEach(async () => {
  for (const app of applications.splice(0)) await app.close();
});
async function setup(legacy = true) {
  const root = await temporaryDirectory(),
    dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  if (legacy) {
    const db = new Database(join(root, 'app.db'));
    db.exec(await fixtureText('schema.sql'));
    db.exec(await fixtureText('data.sql'));
    db.close();
  }
  const settings = loadSettings(
    { APP_SECRET_KEY: 'synthetic-legacy-fixture-key-not-a-real-secret', ADMIN_PASSWORD: 'synthetic-admin-password' },
    { config_dir: root, data_dir: join(root, 'data') },
  );
  const app = await createApp({
    settings,
    dispatcher,
    diskUsage: () => ({ total: 1000000000000n, free: 800000000000n }),
  });
  applications.push(app);
  if (legacy) await copyLegacyArchives(app.storage);
  const login = await app.http.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'synthetic-admin-password' },
  });
  const cookie = login.cookies[0]!;
  return { app, headers: { cookie: `${cookie.name}=${cookie.value}` }, dispatcher };
}

describe('legacy HTTP fixtures', () => {
  it.each(Object.keys(samples))('keeps the original response for %s', async (path) => {
    const { app, headers } = await setup();
    const response = await app.http.inject({ url: path, headers });
    expect(response.statusCode, response.body).toBe(200);
    const body = parseJson(response.body) as Record<string, unknown>;
    if (path === '/api/settings') {
      // Node 版新增的全局收藏起点默认空串，其余字段须与旧接口完全一致。
      const effective = { ...(body.effective as Record<string, unknown>) };
      const env = { ...(body.env as Record<string, unknown>) };
      expect(effective.favorite_since).toBe('');
      expect(env.favorite_since).toBe('');
      delete effective.favorite_since;
      delete env.favorite_since;
      expect({ ...body, effective, env }).toEqual(samples[path]);
      return;
    }
    if (path === '/api/folders?remote=false') {
      // Node 版新增的收藏夹起点与归档计数单独校验，其余字段须与旧接口完全一致。
      const folders = (body.folders as Record<string, unknown>[]).map(
        ({ since, effective_since, archived_items, ...rest }) => {
          expect({ since, effective_since, archived_items }).toEqual({
            since: null,
            effective_since: null,
            archived_items: 1,
          });
          return rest;
        },
      );
      expect({ ...body, folders }).toEqual(samples[path]);
      return;
    }
    if (path === '/api/health') {
      // 版本号随 package.json 演进，其余健康检查字段须与旧接口完全一致。
      expect(body).toEqual({ ...samples[path], version });
      return;
    }
    expect(body).toEqual(samples[path]);
  });
  it.each(Object.entries(textSamples))('keeps legacy export %s', async (path, sample) => {
    const { app, headers } = await setup();
    const response = await app.http.inject({ url: path, headers });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-type']).toBe(sample.content_type);
    if (path === '/metrics') {
      expect(response.body).toBe(sample.body.replace('version="0.1.0"', `version="${version}"`));
      return;
    }
    expect(response.body).toBe(sample.body);
  });
});
describe('library mutation APIs', () => {
  const bvid = 'BV17x411w7KC',
    aid = bv2av(bvid);
  it('requires admin and validates filters and identifiers', async () => {
    const { app, headers } = await setup();
    expect((await app.http.inject('/api/videos')).statusCode).toBe(401);
    for (const path of [
      '/api/videos?page=0',
      '/api/videos?remote_status=invalid',
      '/api/videos?fav_from=invalid',
      '/api/videos/invalid',
    ])
      expect((await app.http.inject({ url: path, headers })).statusCode).toBe(422);
    expect((await app.http.inject({ url: '/api/videos?page_size=101', headers })).statusCode).toBe(422);
    expect((await app.http.inject({ url: `/api/videos/${bvid}`, headers })).statusCode).toBe(404);
  });
  it('deduplicates manual rescue and downloads and cancels active tasks', async () => {
    const { app, headers } = await setup(false);
    const request = () => app.http.inject({ method: 'POST', url: `/api/videos/${bvid}/download`, headers });
    const first = await request(),
      again = await request();
    expect(first.statusCode).toBe(202);
    expect(first.json()).toMatchObject({ type: 'rescue', aid: String(aid), created: true });
    expect(again.json()).toMatchObject({ id: first.json().id, created: false });
    const cancelled = await app.http.inject({ method: 'POST', url: `/api/jobs/${first.json().id}/cancel`, headers });
    expect(cancelled.json().status).toBe('cancelled');
    const retry = await app.http.inject({ method: 'POST', url: `/api/jobs/${first.json().id}/retry`, headers });
    expect(retry.json()).toMatchObject({ status: 'queued', attempts: 0 });
  });
  it('removes all video records and search entries atomically while preserving folder history', async () => {
    const { app, headers } = await setup();
    const result = await app.http.inject({ method: 'DELETE', url: '/api/videos/BV1ASnE65EWM', headers });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ aid: '9007199254740993', files_deleted: false });
    expect(app.library.list().total).toBe(0);
    expect(app.db.all('SELECT * FROM video_fts')).toHaveLength(0);
    expect(app.db.all('SELECT * FROM danmaku')).toHaveLength(0);
    expect(app.db.all('SELECT * FROM comment')).toHaveLength(0);
    expect(app.db.all('SELECT * FROM favorite_item')).toHaveLength(1);
    const restored = await app.http.inject({ method: 'DELETE', url: '/api/sync-exclusions/9007199254740993', headers });
    expect(restored.statusCode, restored.body).toBe(200);
    const payload = object(parseJson(restored.body));
    expect(payload.aid).toBe('9007199254740993');
    expect(app.queue.get(BigInt(payload.rescue_job as number))?.payload.aid).toBe(9007199254740993n);
  });
  it('keeps folder patch null semantics and schedules enabled modes', async () => {
    const { app, headers } = await setup();
    app.db.run('UPDATE video SET comment_full_fetched_at=NULL');
    const path = '/api/folders/9007199254741015';
    expect(
      (
        await app.http.inject({
          method: 'PATCH',
          url: path,
          headers,
          payload: { monitored: false, quality_policy: 'max:1080P' },
        })
      ).statusCode,
    ).toBe(200);
    const enabled = await app.http.inject({
      method: 'PATCH',
      url: path,
      headers,
      payload: { monitored: true, quality_policy: null, full_comment_mode: true },
    });
    expect(enabled.json()).toMatchObject({ monitored: true, quality_policy: null, full_comment_mode: true });
    expect(enabled.json().job).toBeDefined();
    expect(enabled.json().full_comment_jobs).toBe(1);
    const untouched = await app.http.inject({
      method: 'PATCH',
      url: path,
      headers,
      payload: { monitored: null, full_comment_mode: null },
    });
    expect(untouched.json()).toMatchObject({ monitored: true, full_comment_mode: true });
    expect(
      (await app.http.inject({ method: 'PATCH', url: path, headers, payload: { quality_policy: 'wrong' } })).statusCode,
    ).toBe(422);
  });
});
