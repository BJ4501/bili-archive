// The simulated bilibili without the userscript: the "original site" behaviour later modules
// compare against.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

interface SimState {
  state: string
  bvid: string | null
  playurlSource: string | null
  playurlRequests: number
  view: { title: string } | null
  danmaku: { content: string }[]
  segments: { index: number; status: number; count: number }[]
  subtitle: { url: string; body: unknown[] | null } | null
  worker: { ok: boolean; status: number; firstBox: string } | null
  comments?: { mainPages: number; replies: number; subPages: number; writes: string[] }
  errors: string[]
  navigations: number
  dmPost?: number
}

const state = (page: Page): Promise<SimState> => page.evaluate(() => (window as unknown as { __sim: SimState }).__sim)
const currentTime = (page: Page): Promise<number> => page.locator('#v').evaluate((v: HTMLVideoElement) => v.currentTime)
const comments = (page: Page) => page.locator('bili-comments')

test('original page plays from inline __playinfo__ and loads danmaku, subtitles, view and comments', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main), { script: false })
  await expect(page).toHaveTitle(/^（模拟）演示视频：多P与换源/)
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  const s = await state(page)
  expect(s.playurlSource).toBe('playinfo')
  expect(s.playurlRequests).toBe(0)
  expect(s.view?.title).toMatch(/^（模拟）/)
  expect(sim.cdn.length).toBeGreaterThan(0)
  await expect.poll(async () => (await state(page)).danmaku.length).toBeGreaterThan(0)
  expect((await state(page)).danmaku[0]?.content).toContain('（模拟）原站弹幕')
  await expect.poll(async () => (await state(page)).subtitle?.body?.length ?? 0).toBe(2)
  await expect(page.locator('#sim-subtitle')).toContainText('（模拟）原站字幕')
  expect(sim.api).toEqual(expect.arrayContaining(['GET /x/web-interface/wbi/view', 'GET /x/player/wbi/v2', 'GET /x/v2/dm/wbi/web/seg.so']))
  expect(sim.external).toEqual([])
  await expect(comments(page).locator('.r')).toHaveCount(20)
  await expect(comments(page).locator('.count')).toHaveText('评论 45')
  expect((await state(page)).errors).toEqual([])
})

test('comments page through main and open sub-replies', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main), { script: false })
  const list = comments(page)
  await expect(list.locator('.r')).toHaveCount(20)
  await list.getByRole('button', { name: '加载更多' }).click()
  await expect(list.locator('.r')).toHaveCount(40)
  await list.getByRole('button', { name: '加载更多' }).click()
  await expect(list.locator('.r')).toHaveCount(45)
  await expect(list.getByRole('button', { name: '加载更多' })).toBeHidden()
  await list.locator('.r[data-rpid="900000"]').getByRole('button', { name: '查看 3 条回复' }).click()
  await expect(list.locator('.r.sub')).toHaveCount(3)
  await expect(list.locator('.r.sub').first()).toContainText('（模拟）楼中楼')
  expect((await state(page)).comments).toMatchObject({ mainPages: 3, subPages: 1 })
})

test('write operations POST to the simulated API', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main), { script: false })
  await page.locator('#dm-input').fill('发一条弹幕')
  await page.locator('#dm-send').click()
  await expect.poll(async () => (await state(page)).dmPost).toBe(0)
  const list = comments(page)
  await list.locator('.reply-input').fill('一条评论')
  await list.getByRole('button', { name: '发布' }).click()
  await list.locator('.r').first().getByRole('button', { name: '点赞' }).click()
  await expect.poll(() => sim.writes.map((w) => w.path)).toEqual(['/x/v2/dm/post', '/x/v2/reply/add', '/x/v2/reply/action'])
  expect(sim.writes[0]?.body).toMatchObject({ msg: '发一条弹幕', oid: seed.cids.main_p1 })
  expect(sim.writes[1]?.body).toMatchObject({ message: '一条评论', oid: seed.aids.main })
})

test('without __playinfo__ the player requests playurl', async ({ page, context, us, sim, seed }) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, '__playinfo__', { configurable: true, get: () => undefined, set: () => undefined })
  })
  await us.open(page, sim.url(seed.videos.main), { script: false })
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  const s = await state(page)
  expect(s.playurlSource).toBe('xhr')
  expect(s.playurlRequests).toBe(1)
  expect(sim.api).toContain('GET /x/player/wbi/playurl')
})

test('danmaku segments follow currentTime and end with 304', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main, 'p=2'), { script: false })
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.2)
  await page.locator('#v').evaluate((v: HTMLVideoElement) => (v.currentTime = 400))
  await expect.poll(async () => (await state(page)).segments.map((x) => x.index)).toContain(2)
  await page.locator('#v').evaluate((v: HTMLVideoElement) => (v.currentTime = 740))
  await expect.poll(async () => (await state(page)).segments.map((x) => x.index)).toContain(3)
  const s = await state(page)
  expect(s.segments.every((x) => x.status === 200 && x.count > 0)).toBe(true)
  const status = await page.evaluate(async (cid) => {
    const r = await fetch(`https://api.bilibili.com/x/v2/dm/wbi/web/seg.so?type=1&oid=${cid}&segment_index=4`)
    return r.status
  }, seed.cids.main_p2)
  expect(status).toBe(304)
})

test('pushState switches to another video and re-requests everything', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main), { script: false })
  await expect(comments(page).locator('.r')).toHaveCount(20)
  const before = sim.api.length
  await page.locator(`.sim-related a[data-bvid="${seed.unarchived.bvid}"]`).click()
  await expect(page).toHaveURL(sim.url(seed.unarchived.bvid))
  await expect(page.locator('h1.video-title')).toHaveText('（模拟）未收录视频')
  await expect(page).toHaveTitle('（模拟）未收录视频_哔哩哔哩_bilibili')
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  const s = await state(page)
  expect(s).toMatchObject({ bvid: seed.unarchived.bvid, playurlSource: 'xhr', navigations: 1 })
  const after = sim.api.slice(before)
  for (const call of ['GET /x/web-interface/wbi/view', 'GET /x/player/wbi/playurl', 'GET /x/v2/dm/wbi/web/seg.so', 'GET /x/player/wbi/v2', 'GET /x/v2/reply/wbi/main']) {
    expect(after).toContain(call)
  }
  await page.goBack()
  await expect(page.locator('h1.video-title')).toHaveText(/^（模拟）演示视频/)
})

test('error page variant for a deleted video', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.deleted), { script: false })
  await expect(page.locator('h1.error-title')).toHaveText('视频去哪了呢？')
  expect((await state(page)).state).toBe('error-page')
  expect(await page.evaluate(() => (window as unknown as { __INITIAL_STATE__: { error: { code: number } } }).__INITIAL_STATE__.error.code)).toBe(404)
  expect(await page.evaluate(() => typeof (window as unknown as { __playinfo__?: unknown }).__playinfo__)).toBe('undefined')
})

test('?worker fetches a media range from a dedicated worker', async ({ page, us, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main, 'worker'), { script: false })
  await expect.poll(async () => (await state(page)).worker, { timeout: 15_000 }).toMatchObject({ ok: true, status: 206, firstBox: 'ftyp' })
})

test('list pages take the bvid from the query', async ({ page, us, seed }) => {
  await us.open(page, `https://www.bilibili.com/list/ml1?bvid=${seed.videos.main}`, { script: false })
  await expect(page.locator('h1.video-title')).toHaveText(/^（模拟）演示视频/)
})
