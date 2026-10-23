// M2-06 dead video pages (F-US-11) on the simulated bilibili. The landing page path and the
// jump styles are assumptions (RULES.dead), not verified against bilibili.
import type { Page } from '@playwright/test'
import { NAS, type SeedInfo } from './env'
import { expect, findTokenLeaks, test } from './fixtures'
import type { Gm } from './gm'

const LANDING = 'https://www.bilibili.com/404'
const banner = (page: Page) => page.getByTestId('ba-dead')
const openLink = (page: Page) => banner(page).getByRole('link', { name: '在 NAS 播放器中打开' })

async function nasTitle(seed: SeedInfo, bvid: string): Promise<string> {
  const response = await fetch(`${NAS}/compat/lookup?bvid=${bvid}`, { headers: { Authorization: `Bearer ${seed.token}` } })
  return ((await response.json()) as { data: { title: string } }).data.title
}

async function deadSource(page: Page, gm: Gm): Promise<string> {
  await gm.click(page, '复制诊断信息')
  const dialog = page.getByRole('dialog', { name: '诊断信息' })
  const report = JSON.parse(await dialog.locator('textarea').inputValue()) as { dead: { source: string } }
  await dialog.getByRole('button', { name: '关闭' }).click()
  return report.dead.source
}

async function expectArchivedBanner(page: Page, seed: SeedInfo, bvid: string): Promise<void> {
  const title = await nasTitle(seed, bvid)
  await expect(banner(page)).toHaveText(new RegExp(`此视频在 B 站已失效，NAS 已收录：${title}（${bvid}）`))
  await expect(openLink(page)).toHaveAttribute('href', `${NAS}/watch/${bvid}`)
  await expect(openLink(page)).toHaveAttribute('target', '_blank')
}

test('an archived video bilibili reports as deleted gets a banner opening the NAS player', async ({ page, context, us, sim, seed }) => {
  const bvid = seed.videos.deleted
  us.configure()
  await us.open(page, sim.url(bvid))
  await expect(page.locator('h1.error-title')).toHaveText('视频去哪了呢？')
  await expectArchivedBanner(page, seed, bvid)
  const popup = context.waitForEvent('page')
  await openLink(page).click()
  const opened = await popup
  expect(opened.url()).toBe(`${NAS}/watch/${bvid}`)
  await opened.close()
  await banner(page).getByRole('button', { name: '关闭' }).click()
  await expect(banner(page)).toBeHidden()
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})

test('a deleted video NAS does not have says so, without a link', async ({ page, us, sim, seed }) => {
  const bvid = seed.unarchived.bvid
  sim.kill(bvid)
  us.configure()
  await us.open(page, sim.url(bvid))
  await expect(banner(page)).toHaveText(new RegExp(`此视频在 B 站已失效，NAS 未收录（${bvid}）`))
  await expect(openLink(page)).toBeHidden()
})

test('a client-side jump to the landing page keeps the bvid in GM storage', async ({ page, us, gm, sim, seed }) => {
  const bvid = seed.videos.deleted
  sim.landing = 'client'
  us.configure()
  await us.open(page, sim.url(bvid))
  await page.waitForURL(LANDING)
  await expect(page.locator('h1.error-title')).toHaveText('出错啦！')
  await expectArchivedBanner(page, seed, bvid)
  expect(await deadSource(page, gm)).toBe('mark')
  await expect.poll(() => gm.values.get('deadMark')).toBeNull()
})

test('a server-side jump to the landing page takes the bvid from the URL', async ({ page, us, gm, sim, seed }) => {
  const bvid = seed.videos.deleted
  sim.landing = 'server'
  us.configure()
  await us.open(page, sim.url(bvid))
  expect(new URL(page.url()).pathname).toBe('/404')
  await expectArchivedBanner(page, seed, bvid)
  expect(await deadSource(page, gm)).toBe('url')
})

test('late injection still recognizes the dead page', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.deleted), { late: true })
  await expectArchivedBanner(page, seed, seed.videos.deleted)
})

test('live videos and the unconfigured script show no banner', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect(banner(page)).toBeHidden()
  us.gm.values.delete('config')
  await us.open(page, sim.url(seed.videos.deleted))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'unconfigured')
  await expect(banner(page)).toBeHidden()
})
