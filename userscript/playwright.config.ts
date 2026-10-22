import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { CONFIG_DIR, DATA_DIR, E2E_DIR, E2E_PORT, ROOT, USERSCRIPT } from './e2e/env'

const serverDir = resolve(ROOT, '../server')
const python = process.env.E2E_PYTHON ?? join(serverDir, '.venv/bin/python')

if (!existsSync(USERSCRIPT)) {
  throw new Error('userscript/dist is missing: run `npm run build` before `npm run e2e`')
}

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`
const seed = `${quote(python)} -m tests.seed_demo ${quote(CONFIG_DIR)} ${quote(DATA_DIR)}`
const serve = [
  `exec ${quote(python)} -m tests.e2e_server --port ${E2E_PORT}`,
  `--config ${quote(CONFIG_DIR)} --data ${quote(DATA_DIR)} --userscript ${quote(USERSCRIPT)}`,
].join(' ')

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `rm -rf ${quote(E2E_DIR)} && ${seed} > /dev/null && ${serve}`,
    cwd: serverDir,
    url: `http://127.0.0.1:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
