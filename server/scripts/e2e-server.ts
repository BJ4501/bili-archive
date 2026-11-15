import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MockAgent } from 'undici';
import { createApp } from '../src/app/create-app.js';
import { loadSettings } from '../src/config/settings.js';
import { DEMO_PASSWORD, DEMO_SECRET } from './seed-demo.js';

/** 浏览器/API 回归共用真实路由与数据库，但不启动后台任务，任何外网请求都会失败。 */
export async function buildE2EApp(
  config: string,
  data: string,
  webDist?: string,
  origins: string[] = [],
  userscript?: string,
) {
  // 不继承开发环境的数据目录和 Webhook，环境变量仅用于显式选择测试密码与密钥。
  const settings = loadSettings(
    {},
    {
      app_secret_key: process.env.APP_SECRET_KEY || DEMO_SECRET,
      admin_password: process.env.ADMIN_PASSWORD || DEMO_PASSWORD,
      config_dir: config,
      data_dir: data,
      web_dist_dir: webDist,
      cors_origins: origins,
      userscript_path: userscript,
      webhook_url: '',
    },
  );

  const dispatcher = new MockAgent();
  dispatcher.disableNetConnect();

  try {
    return await createApp({ settings, dispatcher, background: false });
  } catch (error) {
    await dispatcher.close();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      data: { type: 'string' },
      port: { type: 'string', default: '18686' },
      'web-dist': { type: 'string', default: fileURLToPath(new URL('../../web/dist', import.meta.url)) },
      'cors-origin': { type: 'string', multiple: true },
      userscript: { type: 'string' },
    },
  });
  if (!values.config || !values.data) throw new Error('Usage: e2e-server --config <dir> --data <dir> [--port port]');

  const app = await buildE2EApp(
    values.config,
    values.data,
    values['web-dist'],
    values['cors-origin'],
    values.userscript,
  );

  const close = () => {
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);

  try {
    await app.http.listen({ host: '127.0.0.1', port: Number(values.port) });
  } catch (error) {
    await app.close();
    throw error;
  }
}
