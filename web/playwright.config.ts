import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { CONFIG_DIR, DATA_DIR, E2E_PORT } from './e2e/env';

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '../server');
const dist = join(here, 'dist');
const node = process.execPath;

if (!existsSync(join(dist, 'index.html'))) {
  throw new Error('web/dist is missing: run `npm run build` before `npm run e2e`');
}

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const seed = `${quote(node)} --import tsx scripts/seed-demo.ts ${quote(CONFIG_DIR)} ${quote(DATA_DIR)}`;
const serve = [
  `exec ${quote(node)} --import tsx scripts/e2e-server.ts --port ${E2E_PORT}`,
  `--config ${quote(CONFIG_DIR)} --data ${quote(DATA_DIR)} --web-dist ${quote(dist)}`,
].join(' ');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${E2E_PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `${seed} > /dev/null && ${serve}`,
    cwd: serverDir,
    url: `http://127.0.0.1:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
