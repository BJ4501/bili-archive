import { join } from 'node:path';
import { MockAgent } from 'undici';
import { afterEach } from 'vitest';
import { createApp, type Application } from '../../src/app/create-app.js';
import { loadSettings } from '../../src/config/settings.js';
import { Database } from '../../src/infrastructure/database/database.js';
import { epoch, systemClock, type Clock } from '../../src/shared/time.js';
import { fixtureText, temporaryDirectory } from './fixtures.js';

const applications: Application[] = [];

afterEach(async () => {
  for (const app of applications.splice(0)) await app.close();
});

/** 使用隔离数据库和禁外网的 MockAgent；legacy 先装载冻结旧库，再走真实应用迁移。 */
export async function testApplication(legacy = false, clock: Clock = systemClock) {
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
    { config_dir: root, data_dir: join(root, 'data'), rate_limit_rps: 1000000 },
  );
  const app = await createApp({ settings, dispatcher, clock });
  applications.push(app);

  // 只预置指纹、票据和 nav 的公共准备请求，业务请求必须由各测试显式声明。
  const api = dispatcher.get('https://api.bilibili.com'),
    json = { headers: { 'content-type': 'application/json' } };
  api
    .intercept({ path: '/x/frontend/finger/spi' })
    .reply(200, { code: 0, data: { b_3: 'fixture3', b_4: 'fixture4' } }, json);
  api
    .intercept({ method: 'POST', path: /^\/bapis\// })
    .reply(200, { code: 0, data: { ticket: 'fixture', created_at: epoch(clock.now()), ttl: 259200 } }, json);
  api.intercept({ path: '/x/web-interface/nav' }).reply(
    200,
    {
      code: 0,
      data: {
        isLogin: true,
        mid: 1,
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
        },
      },
    },
    json,
  );

  const session = await app.auth.login('synthetic-admin-password');
  return { app, api, dispatcher, root, json, headers: { cookie: `ba_session=${session}` } };
}
