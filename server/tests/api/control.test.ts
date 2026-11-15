import { join } from 'node:path';
import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type Application } from '../../src/app/create-app.js';
import { loadSettings } from '../../src/config/settings.js';
import { object, parseJson } from '../../src/shared/json.js';
import { temporaryDirectory } from '../support/fixtures.js';

const applications: Application[] = [];
afterEach(async () => {
  await Promise.all(applications.splice(0).map((app) => app.close()));
});
async function setup() {
  const root = await temporaryDirectory(),
    dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  const settings = loadSettings(
    {
      APP_SECRET_KEY: 'synthetic-http-fixture-secret',
      ADMIN_PASSWORD: 'fixture-password',
    },
    { config_dir: root, data_dir: join(root, 'data'), rate_limit_rps: 1000000 },
  );
  const app = await createApp({ settings, dispatcher });
  applications.push(app);
  const login = await app.http.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'fixture-password' },
  });
  expect(login.statusCode).toBe(200);
  const cookie = login.cookies[0]!;
  return { app, headers: { cookie: `${cookie.name}=${cookie.value}` }, dispatcher };
}

describe('authentication and control APIs', () => {
  it('requires an administrator session and keeps cookie attributes', async () => {
    const { app } = await setup();
    expect((await app.http.inject('/api/settings')).statusCode).toBe(401);
    const wrong = await app.http.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'wrong' } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ detail: 'invalid password' });
    const login = await app.http.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-proto': 'https' },
      payload: { password: 'fixture-password' },
    });
    expect(login.headers['set-cookie']).toMatch(/HttpOnly/);
    expect(login.headers['set-cookie']).toMatch(/Secure/);
    expect(login.headers['set-cookie']).toMatch(/SameSite=Lax/);
    const logout = await app.http.inject({ method: 'POST', url: '/api/auth/logout' });
    expect(logout.json()).toEqual({ ok: true });
    expect(logout.headers['set-cookie']).toMatch(/ba_session=;/);
  });
  it('returns validation errors rather than coercing passwords', async () => {
    const { app } = await setup();
    for (const payload of ['{"password":9007199254740993}', '{"password":12}', '{}', '{']) {
      const response = await app.http.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'content-type': 'application/json' },
        payload,
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(Array.isArray(response.json().detail)).toBe(true);
    }
  });
  it('preserves 64-bit JSON account IDs through validation, persistence and serialization', async () => {
    const { app, headers } = await setup();
    const response = await app.http.inject({
      method: 'PUT',
      url: '/api/bili/mode',
      headers: { ...headers, 'content-type': 'application/json' },
      payload: '{"mode":"alt","target_mid":9007199254740993}',
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(object(parseJson(response.body)).target_mid).toBe(9007199254740993n);
    expect(app.accounts.current().target_mid).toBe(9007199254740993n);
    expect(
      (
        await app.http.inject({
          method: 'PUT',
          url: '/api/bili/mode',
          headers,
          payload: { mode: 'alt', target_mid: 0 },
        })
      ).statusCode,
    ).toBe(422);
  });
  it('creates one-time tokens, validates scopes, lists no plaintext and revokes idempotently', async () => {
    const { app, headers } = await setup();
    const invalid = await app.http.inject({
      method: 'POST',
      url: '/api/tokens',
      headers,
      payload: { name: 'script', scopes: [] },
    });
    expect(invalid.statusCode).toBe(422);
    const created = await app.http.inject({
      method: 'POST',
      url: '/api/tokens',
      headers,
      payload: { name: ' script ' },
    });
    expect(created.statusCode).toBe(201);
    const token = created.json<{ id: number; name: string; token: string; scopes: string[] }>();
    expect(token.name).toBe('script');
    expect(token.scopes).toEqual(['us:read']);
    expect(token.token).toMatch(/^ba_/);
    expect((await app.http.inject({ url: '/api/tokens', headers })).body).not.toContain(token.token);
    for (let i = 0; i < 2; i++) {
      const revoked = await app.http.inject({ method: 'DELETE', url: `/api/tokens/${token.id}`, headers });
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json().active).toBe(false);
    }
    expect(app.auth.bearer(`Bearer ${token.token}`, 'us:read')).toBeNull();
  });
  it('updates settings atomically without exposing bootstrap secrets', async () => {
    const { app, headers } = await setup();
    const invalid = await app.http.inject({
      method: 'PUT',
      url: '/api/settings',
      headers,
      payload: { rate_limit_rps: 0, download_concurrency: 2 },
    });
    expect(invalid.statusCode).toBe(422);
    expect(app.values.runtime().download_concurrency).toBe(1);
    const valid = await app.http.inject({
      method: 'PUT',
      url: '/api/settings',
      headers,
      payload: { rate_limit_rps: 1, download_concurrency: 2 },
    });
    expect(valid.statusCode).toBe(200);
    expect(app.client.limiter.rate).toBe(1);
    expect(valid.body).not.toContain('synthetic-http-fixture-secret');
    expect(valid.body).not.toContain('fixture-password');
    const reset = await app.http.inject({
      method: 'PUT',
      url: '/api/settings',
      headers,
      payload: { download_concurrency: null },
    });
    expect(reset.json().effective.download_concurrency).toBe(1);
  });
  it('logs in through QR, persists encrypted credentials and refreshes them without rolling back on confirm failure', async () => {
    const { app, headers, dispatcher } = await setup();
    const api = dispatcher.get('https://api.bilibili.com');
    const passport = dispatcher.get('https://passport.bilibili.com');
    const json = { headers: { 'content-type': 'application/json' } };
    api
      .intercept({ path: '/x/frontend/finger/spi' })
      .reply(200, { code: 0, data: { b_3: 'device3', b_4: 'device4' } }, json);
    api.intercept({ method: 'POST', path: /^\/bapis\// }).reply(
      200,
      {
        code: 0,
        data: {
          ticket: 'fixture-ticket',
          created_at: Math.floor(Date.now() / 1000),
          ttl: 259200,
        },
      },
      json,
    );
    passport.intercept({ path: '/x/passport-login/web/qrcode/generate' }).reply(
      200,
      {
        code: 0,
        data: { qrcode_key: 'fixture-qr', url: 'https://www.bilibili.com/fixture-qr' },
      },
      json,
    );
    const qr = await app.http.inject({ method: 'POST', url: '/api/bili/qrcode', headers });
    expect(qr.statusCode, qr.body).toBe(200);
    expect(qr.json()).toMatchObject({ key: 'fixture-qr', expires_in: 180 });
    expect(qr.json().svg).toContain('<svg');
    passport.intercept({ path: '/x/passport-login/web/qrcode/poll?qrcode_key=fixture-qr' }).reply(
      200,
      {
        code: 0,
        data: { code: 0, refresh_token: 'old-refresh', url: '' },
      },
      {
        headers: {
          ...json.headers,
          'set-cookie': ['SESSDATA=old-session; Path=/', 'bili_jct=old-csrf; Path=/', 'DedeUserID=123456; Path=/'],
        },
      },
    );
    api.intercept({ path: '/x/web-interface/nav' }).reply(
      200,
      {
        code: 0,
        data: { isLogin: true, mid: 123456, uname: 'fixture-user', vipStatus: 1 },
      },
      json,
    );
    const status = await app.http.inject({ url: '/api/bili/qrcode/fixture-qr/status', headers });
    expect(status.json()).toEqual({ state: 'success', message: '' });
    expect(app.accounts.status()).toMatchObject({ logged_in: true, auto_refresh: true, uname: 'fixture-user' });
    passport
      .intercept({ path: '/x/passport-login/web/cookie/info?csrf=old-csrf' })
      .reply(200, { code: 0, data: { refresh: true, timestamp: 1792554570123 } }, json)
      .times(2);
    dispatcher
      .get('https://www.bilibili.com')
      .intercept({ path: /^\/correspond\/1\/[a-f0-9]{256}$/ })
      .reply(200, '<div id="1-name">refresh-csrf</div>');
    passport
      .intercept({
        method: 'POST',
        path: '/x/passport-login/web/cookie/refresh',
        body: 'csrf=old-csrf&refresh_csrf=refresh-csrf&source=main_web&refresh_token=old-refresh',
      })
      .reply(
        200,
        { code: 0, data: { refresh_token: 'new-refresh' } },
        {
          headers: { ...json.headers, 'set-cookie': ['SESSDATA=new-session; Path=/', 'bili_jct=new-csrf; Path=/'] },
        },
      );
    passport
      .intercept({ method: 'POST', path: '/x/passport-login/web/confirm/refresh' })
      .reply(200, { code: -400, message: 'confirm failed' }, json);
    expect(await app.accounts.refreshIfNeeded()).toBe(true);
    expect(app.client.credential?.refreshToken).toBe('new-refresh');
    expect(app.client.credential?.cookies.SESSDATA).toBe('new-session');
    const current = app.accounts.current();
    expect(current.cookie_enc?.toString('utf8')).not.toContain('new-session');
    expect(current.refresh_token_enc?.toString('utf8')).not.toContain('new-refresh');
  });
  it('handles cookie import warnings and QR lookup errors without exposing credentials', async () => {
    const { app, headers, dispatcher } = await setup();
    const api = dispatcher.get('https://api.bilibili.com');
    const json = { headers: { 'content-type': 'application/json' } };
    api
      .intercept({ path: '/x/frontend/finger/spi' })
      .reply(200, { code: 0, data: { b_3: 'device3', b_4: 'device4' } }, json);
    api.intercept({ method: 'POST', path: /^\/bapis\// }).reply(200, { code: -400 }, json);
    api.intercept({ path: '/x/web-interface/nav' }).reply(200, { code: -101, data: { isLogin: false } }, json);
    const imported = await app.http.inject({
      method: 'POST',
      url: '/api/bili/cookie',
      headers,
      payload: { cookie: 'SESSDATA=fixture-session; bili_jct=fixture-csrf' },
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().status).toMatchObject({ status: 'expired', logged_in: false });
    expect(imported.json().warnings).toHaveLength(2);
    expect(imported.body).not.toContain('fixture-session');
    expect(
      (
        await app.http.inject({
          method: 'POST',
          url: '/api/bili/cookie',
          headers,
          payload: { cookie: 'SESSDATA=only' },
        })
      ).statusCode,
    ).toBe(422);
    expect((await app.http.inject({ url: '/api/bili/qrcode/unknown/status', headers })).statusCode).toBe(404);
  });
  it('keeps public health, CORS, OpenAPI, method errors and slash redirects', async () => {
    const { app, headers } = await setup();
    const health = await app.http.inject('/api/health');
    expect(health.json()).toMatchObject({ status: 'ok', db: 'ok' });
    const spec = await app.http.inject('/openapi.json');
    expect(spec.statusCode).toBe(200);
    expect(spec.json().paths).toHaveProperty('/api/auth/login');
    expect((await app.http.inject({ method: 'POST', url: '/api/health' })).statusCode).toBe(405);
    expect((await app.http.inject({ method: 'HEAD', url: '/api/health' })).statusCode).toBe(405);
    expect((await app.http.inject({ url: '/api/tokens/', headers })).statusCode).toBe(307);
    const preflight = await app.http.inject({
      method: 'OPTIONS',
      url: '/api/bili/status',
      headers: {
        origin: 'https://www.bilibili.com',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'Authorization',
      },
    });
    expect(preflight.statusCode).toBe(200);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://www.bilibili.com');
  });
});
