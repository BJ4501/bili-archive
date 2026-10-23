import { defineConfig } from '@playwright/test'
import base from './playwright.config'

export default defineConfig({
  ...base,
  testMatch: 'screenshots.ts',
  projects: [{ name: 'screenshots' }],
})
