// F-US-6 direct mode: playurl points at signed NAS URLs and the player fetches them itself
// (project `chromium-direct`: Local Network Access checks off, backend CORS allows bilibili).
import type { Page } from '@playwright/test'
import { NAS } from './env'
import { expect, findTokenLeaks, test } from './fixtures'

const currentTime = (page: Page): Promise<number> => page.locator('#v').evaluate((v: HTMLVideoElement) => v.currentTime)

test('direct mode plays signed NAS URLs without intercepting media requests', async ({ page, us, gm, sim, seed }) => {
  const media: { url: string; range: string | null; auth: string | null }[] = []
  page.on('request', (request) => {
    if (request.url().startsWith(`${NAS}/media/track/`)) {
      const headers = request.headers()
      media.push({ url: request.url(), range: headers.range ?? null, auth: headers.authorization ?? null })
    }
  })
  us.configure({ mode: 'direct' })
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  expect(sim.cdn).toEqual([])
  expect(gm.requests.filter((r) => r.url.startsWith(`${NAS}/media/`))).toEqual([])
  const playurls = gm.requests.filter((r) => r.url.startsWith(`${NAS}/compat/playurl?`))
  expect(playurls.map((r) => new URL(r.url).searchParams.get('mode'))).toEqual(['direct'])
  expect(media.length).toBeGreaterThan(0)
  for (const request of media) {
    expect(new URL(request.url).searchParams.get('sig')).toBeTruthy()
    expect(request.auth).toBeNull()
  }
  const subtitle = () => page.evaluate(() => (window as unknown as { __sim: { subtitle: { url: string; body: { content: string }[] | null } | null } }).__sim.subtitle)
  await expect.poll(async () => (await subtitle())?.body?.[0]?.content).toBe('第一句字幕')
  expect((await subtitle())?.url).toBe(`https://bili-archive.invalid/subtitle/${seed.cids.main_p1}/zh-CN.json`)
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})
