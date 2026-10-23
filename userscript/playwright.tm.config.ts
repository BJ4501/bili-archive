// Real Tampermonkey run (not a gate): `npm run e2e:tm`, headed on $DISPLAY (default :5).
import { defineConfig } from '@playwright/test'
import base from './playwright.config'

process.env.DISPLAY ??= ':5'

export default defineConfig({
  ...base,
  testDir: './e2e-tm',
  testMatch: '**/*.spec.ts',
  timeout: 240_000,
  projects: [{ name: 'tampermonkey' }],
})
