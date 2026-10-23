// M2-05 view, danmaku, comments, subtitles and the status menu (F-US-7..10, F-US-12) on the
// simulated bilibili in proxy mode.
import type { APIRequestContext, Page } from '@playwright/test'
import { NAS, type SeedInfo } from './env'
import { expect, findTokenLeaks, test } from './fixtures'
import type { Gm } from './gm'

interface SimState {
  playurlSource: string | null
  view: { title: string; aid: number; cid: number } | null
  danmaku: { content: string }[]
  segments: { index: number; status: number; count: number }[]
  subtitle: { lan: string; url: string; body: { content: string }[] | null } | null
  comments: { mainPages: number; replies: number; subPages: number; writes: string[] }
  dmPost?: number
  errors: string[]
}

interface Lookup {
  aid: number
  title: string
  desc: string
}

const SUFFIX = '_哔哩哔哩_bilibili'
const simState = (page: Page): Promise<SimState> => page.evaluate(() => (window as unknown as { __sim: SimState }).__sim)
const currentTime = (page: Page): Promise<number> => page.locator('#v').evaluate((v: HTMLVideoElement) => v.currentTime)
const playing = (page: Page) => expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
const comments = (page: Page) => page.locator('bili-comments')
const compatPaths = (gm: Gm) => gm.requests.map((r) => new URL(r.url).pathname)

async function lookup(seed: SeedInfo, bvid: string): Promise<Lookup> {
  const response = await fetch(`${NAS}/compat/lookup?bvid=${bvid}`, { headers: { Authorization: `Bearer ${seed.token}` } })
  return ((await response.json()) as { data: Lookup }).data
}

/** Clicks a menu item that reloads the page and waits for the new document. */
async function clickReload(page: Page, gm: Gm, name: string): Promise<void> {
  const loaded = page.waitForEvent('load')
  await gm.click(page, name).catch(() => undefined)
  await loaded
}

async function jobsFor(request: APIRequestContext, seed: SeedInfo, aid: string): Promise<{ type: string; target: string }[]> {
  const login = await request.post(`${NAS}/api/auth/login`, { data: { password: seed.password } })
  expect(login.ok()).toBe(true)
  const jobs = (await (await request.get(`${NAS}/api/jobs?page_size=200`)).json()) as { items: { type: string; target: string }[] }
  return jobs.items.filter((j) => j.target === aid)
}

test('title, description and document.title show the latest NAS revision; view comes from NAS', async ({ page, us, gm, sim, seed }) => {
  const nas = await lookup(seed, seed.videos.main)
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect(page.locator('h1.video-title')).toHaveText(nas.title)
  await expect(page.locator('#v_desc')).toHaveText(nas.desc)
  await expect(page).toHaveTitle(`${nas.title}${SUFFIX}`)
  await expect.poll(async () => (await simState(page)).view?.title).toBe(nas.title)
  expect(sim.api).not.toContain('GET /x/web-interface/wbi/view')
  expect(compatPaths(gm)).toContain('/compat/view')
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})

test('the danmaku layer shows the seeded danmaku from /compat/dm/seg.so', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await playing(page)
  await expect.poll(async () => (await simState(page)).segments).toEqual([{ index: 1, status: 200, count: 6 }])
  const texts = (await simState(page)).danmaku.map((d) => d.content)
  expect(texts).toContain('滚动弹幕')
  expect(texts.some((t) => t.includes('原站弹幕'))).toBe(false)
  await expect(page.locator('#dm-layer .dm', { hasText: '底部绿色小字' })).toHaveCount(1, { timeout: 10_000 })
  expect(sim.api.filter((a) => a.includes('/dm/'))).toEqual([])
  const dm = gm.requests.find((r) => r.url.startsWith(`${NAS}/compat/dm/seg.so`))
  expect(new URL(dm!.url).searchParams.get('oid')).toBe(seed.cids.main_p1)
})

test('the comment component renders NAS comments, next pages and sub-replies', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(comments(page).locator('.count')).toHaveText('评论 39')
  await expect(comments(page).locator('.r .msg').first()).toHaveText('置顶评论：欢迎观看')
  await expect(comments(page).getByText('原站评论')).toHaveCount(0)
  const first = await comments(page).locator('.list > .r').count()
  await comments(page).locator('.more').click()
  await expect.poll(() => comments(page).locator('.list > .r').count()).toBeGreaterThan(first)
  await comments(page).locator(`.r[data-rpid="${seed.reply_root}"] .open-sub`).click()
  await expect(comments(page).locator('.r.sub .msg').first()).toHaveText('楼中楼：UP 的回复')
  expect(sim.api.filter((a) => a.includes('/reply/'))).toEqual([])
  expect(compatPaths(gm).filter((p) => p.startsWith('/compat/reply/'))).toEqual(['/compat/reply/main', '/compat/reply/main', '/compat/reply/reply'])
  expect((await simState(page)).errors).toEqual([])
})

test('subtitle_url points at the placeholder and the BCC comes from NAS through the sandbox', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect.poll(async () => (await simState(page)).subtitle?.body?.[0]?.content, { timeout: 10_000 }).toBe('第一句字幕')
  const subtitle = (await simState(page)).subtitle!
  expect(subtitle).toMatchObject({ lan: 'zh-CN', url: `https://bili-archive.invalid/subtitle/${seed.cids.main_p1}/zh-CN.json` })
  expect(gm.requests.map((r) => r.url)).toContain(`${NAS}/compat/subtitle/${seed.cids.main_p1}/zh-CN.json`)
  expect(sim.api).toContain('GET /x/player/wbi/v2')
})

test('danmaku posts, comment likes and replies pass through to bilibili', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await playing(page)
  await page.locator('#dm-input').fill('来自测试的弹幕')
  await page.locator('#dm-send').click()
  await expect.poll(async () => (await simState(page)).dmPost).toBe(0)
  await comments(page).locator('.r .like').first().click()
  await comments(page).locator('.reply-input').fill('来自测试的评论')
  await comments(page).locator('.reply-send').click()
  await expect.poll(async () => (await simState(page)).comments.writes.sort()).toEqual(['action:0', 'add:0'])
  expect(sim.writes.map((w) => w.path).sort()).toEqual(['/x/v2/dm/post', '/x/v2/reply/action', '/x/v2/reply/add'])
  expect(sim.writes.find((w) => w.path === '/x/v2/dm/post')?.body.msg).toBe('来自测试的弹幕')
  expect(gm.requests.filter((r) => r.method !== 'GET')).toEqual([])
})

test('本页使用 B 站源 reloads into a plain bilibili page until restored', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect.poll(() => gm.menu(page)).toContain('本页使用 B 站源')

  await playing(page)
  const before = gm.requests.length
  sim.api.length = 0
  await clickReload(page, gm, '本页使用 B 站源')
  await expect(us.badge(page)).toHaveAttribute('data-source', 'bili')
  await expect(us.badge(page)).toHaveAttribute('title', /本页已切换为 B 站源/)
  await playing(page)
  await expect(page).toHaveTitle(/^（模拟）/)
  await expect(page.locator('h1.video-title')).toHaveText(/^（模拟）/)
  await expect(comments(page).locator('.r .msg').first()).toContainText('（模拟）原站评论')
  await expect.poll(async () => (await simState(page)).subtitle?.body?.[0]?.content).toBe('（模拟）原站字幕 第一句')
  const s = await simState(page)
  expect(s.playurlSource).toBe('playinfo')
  expect(s.danmaku.every((d) => d.content.includes('原站弹幕'))).toBe(true)
  expect(sim.cdn.length).toBeGreaterThan(0)
  expect(sim.api).toEqual(expect.arrayContaining(['GET /x/web-interface/wbi/view', 'GET /x/v2/reply/wbi/main', 'GET /x/player/wbi/v2']))
  expect(gm.requests.slice(before)).toEqual([])
  expect(await page.evaluate(() => sessionStorage.getItem('bili-archive:bili-source'))).toBe(JSON.stringify([seed.videos.main]))
  expect(await gm.menu(page)).toContain('本页恢复 NAS 接管')

  await clickReload(page, gm, '本页恢复 NAS 接管')
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await playing(page)
  expect((await simState(page)).playurlSource).toBe('xhr')
})

test('加入下载 on an unarchived video creates a backend job', async ({ page, us, gm, sim, seed, request }) => {
  us.configure()
  await us.open(page, sim.url(seed.unarchived.bvid))
  await expect(us.badge(page)).toHaveAttribute('title', /NAS 未收录/)
  await expect.poll(() => gm.menu(page)).toContain('加入下载')
  await gm.click(page, '加入下载')
  await expect(page.getByTestId('ba-toast')).toHaveText(/^已(加入下载队列|在下载队列中)（任务 #\d+/)
  const post = gm.requests.find((r) => r.method === 'POST')
  expect(post).toMatchObject({ url: `${NAS}/compat/enqueue?bvid=${seed.unarchived.bvid}`, status: 202 })
  expect(await jobsFor(request, seed, seed.unarchived.aid)).toEqual([expect.objectContaining({ type: 'rescue' })])
})

test('加入下载 with a us:read-only token reports missing permission', async ({ page, us, gm, sim, seed }) => {
  us.configure({ token: seed.read_only_token })
  await us.open(page, sim.url(seed.unarchived.bvid))
  await expect.poll(() => gm.menu(page)).toContain('加入下载')
  await gm.click(page, '加入下载')
  await expect(page.getByTestId('ba-toast')).toContainText('权限不足')
  await expect(page.getByTestId('ba-toast')).toHaveAttribute('data-kind', 'error')
  expect(gm.requests.find((r) => r.method === 'POST')?.status).toBe(403)
})

test('the archived menu has no 加入下载', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  expect(await gm.menu(page)).toEqual(['设置', '本页使用 B 站源', '复制诊断信息'])
})

test('UGC with markup is shown as text in the replaced title, description and badge', async ({ page, us, sim, seed }) => {
  const nas = await lookup(seed, seed.videos.deleted)
  expect(nas.title).toContain(seed.xss)
  sim.alive(seed.videos.deleted)
  us.configure()
  await us.open(page, sim.url(seed.videos.deleted))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect(page.locator('h1.video-title')).toHaveText(nas.title)
  await expect(page.locator('#v_desc')).toHaveText(nas.desc)
  await expect(page).toHaveTitle(`${nas.title}${SUFFIX}`)
  await playing(page)
  await expect.poll(async () => (await simState(page)).danmaku.map((d) => d.content)).toEqual([seed.xss])
  await page.waitForTimeout(1500)
  expect(await page.locator('h1.video-title img, #v_desc img').count()).toBe(0)
  expect(await page.locator('bili-archive-ui').evaluate((host) => host.shadowRoot!.querySelectorAll('img').length)).toBe(0)
  expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined()
})
