// Screenshots in test-results/screenshots (1440x900) on the simulated bilibili: `npm run screenshots`.
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { ROOT } from './env'
import { expect, test } from './fixtures'

const ASSETS = join(ROOT, 'test-results', 'screenshots')
const shot = (page: Page, name: string) => page.screenshot({ path: join(ASSETS, `${name}.png`) })
const currentTime = (page: Page): Promise<number> => page.locator('#v').evaluate((v: HTMLVideoElement) => v.currentTime)

test.use({ viewport: { width: 1440, height: 900 } })

test('takeover: NAS video playing with the NAS badge', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(1)
  await shot(page, 'takeover-playing')
})

test('danmaku and comments from NAS', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  const comments = page.locator('bili-comments')
  await expect(comments.locator('.r .msg').first()).toHaveText('置顶评论：欢迎观看')
  await page.evaluate(() => window.scrollTo(0, 120))
  await expect(page.locator('#dm-layer .dm', { hasText: '底部绿色小字' })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(1.8)
  await shot(page, 'danmaku-comments')
})

test('dead video banner', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.deleted))
  await expect(page.getByTestId('ba-dead').getByRole('link')).toBeVisible()
  await shot(page, 'dead-banner')
})
