import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { join } from 'node:path';
import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type Application } from '../../src/app/create-app.js';
import { loadSettings } from '../../src/config/settings.js';
import { temporaryDirectory } from '../support/fixtures.js';

const INDEX = '<!doctype html><div id="root">测试页面</div>',
  applications: Application[] = [];
afterEach(async () => {
  for (const app of applications.splice(0)) await app.close();
});
async function web(mode: 'built' | 'missing' | 'none' = 'built', overrides: Record<string, unknown> = {}) {
  const root = await temporaryDirectory(),
    dist = join(root, 'dist'),
    dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  if (mode === 'built') {
    await mkdir(join(dist, 'assets'), { recursive: true });
    await writeFile(join(dist, 'index.html'), INDEX);
    await writeFile(join(dist, 'assets', 'index-abc.js'), 'console.log(1)');
    await writeFile(join(dist, 'favicon.svg'), '<svg/>');
    await writeFile(join(root, 'secret.txt'), 'synthetic outside content');
    await symlink(join(root, 'secret.txt'), join(dist, 'assets', 'escape.js'));
  }
  const app = await createApp({
    dispatcher,
    settings: loadSettings(
      {},
      {
        app_secret_key: 'isolated-web-test-secret-0123456789',
        admin_password: 'synthetic-web-password',
        config_dir: join(root, 'config'),
        data_dir: join(root, 'data'),
        web_dist_dir: mode === 'none' ? null : dist,
        ...overrides,
      },
    ),
  });
  applications.push(app);
  return app.http;
}

describe('legacy Web hosting contract', () => {
  it('serves SPA entry points and HEAD without caching the index', async () => {
    const app = await web();
    for (const path of ['/', '/login', '/admin/jobs', '/watch/BV17x411w7KC', '/watch/anything?p=2', '/unknown']) {
      const response = await app.inject(path);
      expect([response.statusCode, response.body, response.headers['cache-control']]).toEqual([200, INDEX, 'no-cache']);
      expect(response.headers['content-type']).toMatch(/^text\/html/);
    }
    const head = await app.inject({ method: 'HEAD', url: '/watch/BV17x411w7KC' });
    expect([head.statusCode, head.body, Number(head.headers['content-length'])]).toEqual([
      200,
      '',
      Buffer.byteLength(INDEX),
    ]);
  });
  it('serves immutable assets and top-level public files without exposing other files', async () => {
    const app = await web(),
      asset = await app.inject('/assets/index-abc.js');
    expect([asset.statusCode, asset.body, asset.headers['cache-control']]).toEqual([
      200,
      'console.log(1)',
      'public, max-age=31536000, immutable',
    ]);
    expect((await app.inject('/favicon.svg')).body).toBe('<svg/>');
    expect((await app.inject({ method: 'HEAD', url: '/assets/index-abc.js' })).body).toBe('');
    for (const path of ['/assets/missing.js', '/assets/escape.js', '/assets/']) {
      const response = await app.inject(path);
      expect([response.statusCode, response.json()]).toEqual([404, { detail: 'asset not found' }]);
    }
  });
  it('checks encoded traversal paths on the wire without client URL normalization', async () => {
    const app = await web(),
      port = new URL(await app.listen({ host: '127.0.0.1', port: 0 })).port;
    // inject 会先规范化 %2e%2e；原始 HTTP 路径才能验证服务端是否拒绝资源目录逃逸。
    for (const [path, status, body] of [
      ['/assets/%2e%2e/index.html', 404, '{"detail":"asset not found"}'],
      ['/%2e%2e/secret.txt', 200, INDEX],
    ] as const) {
      const result = await new Promise<[number | undefined, string]>((resolve, reject) => {
        get({ hostname: '127.0.0.1', port, path }, (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            text += chunk;
          });
          response.on('end', () => resolve([response.statusCode, text]));
          response.on('error', reject);
        }).on('error', reject);
      });
      expect(result).toEqual([status, body]);
    }
  });
  it('keeps reserved paths and method mismatches out of the SPA fallback', async () => {
    const app = await web();
    for (const path of ['/api/x', '/api', '/media/x', '/compat/x', '/userscript/x.js', '/metrics/x']) {
      const response = await app.inject(path);
      expect([response.statusCode, response.json()]).toEqual([404, { detail: 'Not Found' }]);
    }
    for (const path of ['/api/x', '/login'])
      expect((await app.inject({ method: 'POST', url: path })).statusCode).toBe(404);
    for (const path of ['/api/health', '/watch/anything', '/assets/index-abc.js'])
      expect((await app.inject({ method: 'DELETE', url: path })).statusCode).toBe(405);
  });
  it('does not replace endpoint authentication failures with HTML', async () => {
    const app = await web();
    for (const path of ['/api/videos/BV17x411w7KC', '/media/track/1'])
      expect((await app.inject(path)).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'wrong' } })).statusCode,
    ).toBe(401);
    expect((await app.inject('/api/health')).json().status).toBe('ok');
  });
  it('serves OpenAPI, Swagger and ReDoc without exposing SPA routes in the schema', async () => {
    const app = await web(),
      spec = (await app.inject('/openapi.json')).json();
    expect(spec.paths['/api/health']).toBeDefined();
    expect(Object.keys(spec.paths).some((path) => path.startsWith('/watch') || path.startsWith('/assets'))).toBe(false);
    expect((await app.inject('/docs/')).body.toLowerCase()).toContain('swagger');
    const redoc = await app.inject('/redoc');
    expect(redoc.statusCode).toBe(200);
    expect(redoc.headers['content-type']).toMatch(/^text\/html/);
    expect(redoc.body).toContain('redoc');
    for (const path of ['/openapi.json', '/redoc']) {
      const head = await app.inject({ method: 'HEAD', url: path });
      expect([head.statusCode, head.body]).toEqual([200, '']);
    }
  });
  it('hides OpenAPI, Swagger and ReDoc in production', async () => {
    const app = await web('built', { node_env: 'production' });
    for (const path of ['/openapi.json', '/docs/', '/redoc']) {
      expect((await app.inject(path)).statusCode).toBe(404);
    }
  });
  it('reports an unbuilt configured Web UI without preventing API startup', async () => {
    const app = await web('missing');
    expect((await app.inject('/api/health')).json().status).toBe('ok');
    const response = await app.inject('/watch/BV17x411w7KC');
    expect([response.statusCode, response.json()]).toEqual([404, { detail: 'web ui not built' }]);
    expect((await app.inject('/')).statusCode).toBe(404);
    expect((await app.inject('/api/x')).json()).toEqual({ detail: 'Not Found' });
  });
  it('does not host a Web UI unless WEB_DIST_DIR is configured', async () => {
    const app = await web('none');
    for (const path of ['/', '/watch/BV17x411w7KC']) expect((await app.inject(path)).statusCode).toBe(404);
  });
});
