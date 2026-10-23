// M2-04 video takeover (F-US-3..6) on the simulated bilibili in proxy mode.
import type { Page } from '@playwright/test'
import { NAS } from './env'
import { expect, findTokenLeaks, test } from './fixtures'
import type { Gm } from './gm'

interface SimState {
  bvid: string | null
  playurlSource: string | null
  playurlRequests: number
  worker: { ok: boolean; status?: number; firstBox?: string; url: string } | null
  errors: string[]
}

interface Diagnostics {
  injection: { lateInjection: boolean }
  play: { bvid: string; source: string; reason: string } | null
  rules: Record<string, { hit: number; pass: number; invalid: number }>
  observed: { worker: string[] } | null
}

const MB = 1024 * 1024
const simState = (page: Page): Promise<SimState> => page.evaluate(() => (window as unknown as { __sim: SimState }).__sim)
const currentTime = (page: Page): Promise<number> => page.locator('#v').evaluate((v: HTMLVideoElement) => v.currentTime)
const playing = (page: Page) => expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
const mediaRequests = (gm: Gm) => gm.requests.filter((r) => r.url.startsWith(`${NAS}/media/track/`))
const compatPlayurl = (gm: Gm) => gm.requests.filter((r) => r.url.startsWith(`${NAS}/compat/playurl`))
const isPlaceholder = (url: string) => url.startsWith('https://bili-archive.invalid/')

async function diagnostics(page: Page, gm: Gm): Promise<Diagnostics> {
  await gm.click(page, '复制诊断信息')
  const dialog = page.getByRole('dialog', { name: '诊断信息' })
  const text = await dialog.locator('textarea').inputValue()
  await dialog.getByRole('button', { name: '关闭' }).click()
  return JSON.parse(text) as Diagnostics
}

test('an archived video plays from NAS tracks through the GM proxy', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await playing(page)
  const s = await simState(page)
  expect(s.playurlSource).toBe('xhr')
  expect(s.errors).toEqual([])
  expect(sim.cdn).toEqual([])
  expect(sim.api).not.toContain('GET /x/player/wbi/playurl')
  expect(compatPlayurl(gm).map((r) => r.url)).toEqual([
    `${NAS}/compat/playurl?bvid=${seed.videos.main}&cid=${seed.cids.main_p1}&mode=proxy`,
  ])
  const media = mediaRequests(gm)
  expect(media.length).toBeGreaterThan(0)
  for (const request of media) {
    expect(request.status).toBe(206)
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.Range ?? '') ?? []
    expect(Number(end) - Number(start) + 1, `${request.headers.Range} is at least one chunk`).toBeGreaterThanOrEqual(2 * MB)
  }
  const diag = await diagnostics(page, gm)
  expect(diag.play).toMatchObject({ bvid: seed.videos.main, source: 'nas', reason: 'archived' })
  expect(diag.rules.playurl).toMatchObject({ hit: 1, pass: 0, invalid: 0 })
  expect(diag.rules.track!.hit).toBeGreaterThan(media.length)
  expect(diag.rules.track!.pass).toBe(0)
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})

test('an unarchived video is answered with the stashed __playinfo__ and plays from bilibili', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.unarchived.bvid))
  await playing(page)
  await expect(us.badge(page)).toHaveAttribute('data-source', 'bili')
  expect((await simState(page)).playurlSource).toBe('xhr')
  expect(sim.cdn.length).toBeGreaterThan(0)
  expect(sim.api).not.toContain('GET /x/player/wbi/playurl')
  expect(compatPlayurl(gm)).toEqual([])
  expect(mediaRequests(gm)).toEqual([])
  expect((await diagnostics(page, gm)).play).toMatchObject({ source: 'bili', reason: 'missing' })
})

test('a lookup slower than 2 s passes the playurl request through', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  gm.delay(/\/compat\/lookup\?/, 4000)
  await us.open(page, sim.url(seed.videos.main))
  await playing(page)
  expect(sim.cdn.length).toBeGreaterThan(0)
  expect(compatPlayurl(gm)).toEqual([])
  expect(mediaRequests(gm)).toEqual([])
  await expect(us.badge(page)).toHaveAttribute('data-source', 'bili', { timeout: 10_000 })
  await expect(us.badge(page)).toHaveAttribute('title', /NAS 查询超时/)
  expect((await diagnostics(page, gm)).play).toMatchObject({ source: 'bili', reason: 'timeout' })
})

test('late injection still takes over playurl and warns that takeover may be incomplete', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main), { late: true })
  await playing(page)
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect(us.badge(page)).toContainText('接管可能不完整')
  expect(sim.cdn).toEqual([])
  expect(await page.evaluate(() => typeof (window as unknown as { __playinfo__?: unknown }).__playinfo__)).toBe('undefined')
  expect((await diagnostics(page, gm)).injection.lateInjection).toBe(true)

  await us.open(page, sim.url(seed.unarchived.bvid), { late: true })
  await playing(page)
  expect(sim.api).not.toContain('GET /x/player/wbi/playurl')
  expect(sim.cdn.length).toBeGreaterThan(0)
})

test('the Worker hook proxies placeholder requests made inside a worker', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main, 'worker'))
  await playing(page)
  await expect.poll(async () => (await simState(page)).worker, { timeout: 15_000 }).toMatchObject({
    ok: true,
    status: 206,
    firstBox: 'ftyp',
  })
  expect((await simState(page)).worker?.url).toMatch(/^https:\/\/bili-archive\.invalid\/track\/\d+$/)
  expect(sim.cdn).toEqual([])
  expect((await diagnostics(page, gm)).observed?.worker).toEqual(['https://www.bilibili.com/sim/seg-worker.js'])
})

test('with the Worker hook off, exactly the worker placeholder request reaches the network', async ({ page, us, gm, sim, seed }) => {
  us.configure({ workerHook: false })
  await us.open(page, sim.url(seed.videos.main, 'worker'))
  await playing(page)
  await expect.poll(async () => (await simState(page)).worker, { timeout: 15_000 }).toMatchObject({ ok: false })
  const url = (await simState(page)).worker!.url
  expect(url).toMatch(/^https:\/\/bili-archive\.invalid\/track\/\d+$/)
  expect(sim.takeExternal(isPlaceholder)).toEqual([url])
  expect(sim.cdn).toEqual([])
  expect((await diagnostics(page, gm)).observed?.worker).toEqual(['https://www.bilibili.com/sim/seg-worker.js'])
})

test('an SPA route change to another video is identified again', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.unarchived.bvid))
  await playing(page)
  await expect(us.badge(page)).toHaveAttribute('data-source', 'bili')
  const cdnBefore = sim.cdn.length
  expect(cdnBefore).toBeGreaterThan(0)

  await page.locator(`.sim-related a[data-bvid="${seed.videos.main}"]`).click()
  await expect(page).toHaveURL(sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect.poll(async () => (await simState(page)).bvid).toBe(seed.videos.main)
  await expect.poll(() => mediaRequests(gm).length, { timeout: 15_000 }).toBeGreaterThan(0)
  await playing(page)
  expect(sim.cdn.length).toBe(cdnBefore)
  expect(compatPlayurl(gm).map((r) => new URL(r.url).searchParams.get('bvid'))).toEqual([seed.videos.main])
  expect(gm.requests.filter((r) => r.url.includes('/compat/lookup')).map((r) => new URL(r.url).searchParams.get('bvid'))).toEqual([
    seed.unarchived.bvid,
    seed.videos.main,
  ])

  await page.goBack()
  await expect(page).toHaveURL(sim.url(seed.unarchived.bvid))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'bili')
  await expect.poll(() => sim.cdn.length, { timeout: 15_000 }).toBeGreaterThan(cdnBefore)
})
