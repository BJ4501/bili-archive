import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, expect, type Page } from '@playwright/test'

const VIEWPORT = { width: 1440, height: 900 }

interface Args {
  baseURL: string
  password: string
  outDir: string
  bvid: string | undefined
}

function parseArgs(argv: string[]): Args {
  const [baseURL, password, outDir, bvid] = argv
  if (!baseURL || !password || !outDir) {
    console.error('usage: tsx e2e/screenshots.ts <base-url> <admin-password> <out-dir> [bvid]')
    process.exit(2)
  }
  return { baseURL: baseURL.replace(/\/+$/, ''), password, outDir: resolve(outDir), bvid }
}

async function login(page: Page, password: string): Promise<void> {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login/)
  await page.getByLabel('管理员密码').fill(password)
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/')
}

async function shootLibrary(page: Page, file: string): Promise<string> {
  const titles = page.locator('a.video-title')
  await expect(titles.first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: file })
  const href = await titles.first().getAttribute('href')
  return href ?? ''
}

async function shootWatch(page: Page, path: string, file: string): Promise<void> {
  await page.goto(path)
  await page.getByRole('button', { name: '播放' }).click()
  await expect(page.locator('.danmaku-area .dm').nth(2)).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1_500)
  await page.screenshot({ path: file })
}

async function shootStats(page: Page, file: string): Promise<void> {
  await page.goto('/admin/stats')
  await expect(page.getByRole('heading', { name: '统计' })).toBeVisible()
  await expect(page.getByTestId('circuit-state')).not.toBeEmpty()
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: file })
}

async function main(): Promise<void> {
  const { baseURL, password, outDir, bvid } = parseArgs(process.argv.slice(2))
  mkdirSync(outDir, { recursive: true })
  const origin = new URL(baseURL).origin
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ baseURL, viewport: VIEWPORT, locale: 'zh-CN' })
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'),
    )
    const page = await context.newPage()
    await login(page, password)
    const firstWatch = await shootLibrary(page, join(outDir, 'library.png'))
    await shootWatch(page, bvid ? `/watch/${bvid}` : firstWatch, join(outDir, 'watch.png'))
    await shootStats(page, join(outDir, 'admin-stats.png'))
    console.log(`screenshots written to ${outDir}`)
  } finally {
    await browser.close()
  }
}

await main()
