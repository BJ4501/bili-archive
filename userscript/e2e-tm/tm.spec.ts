// Real Tampermonkey (MV3) in Playwright's bundled Chromium (Chrome stable >= 137 ignores
// --load-extension). Fresh profile each run; installs the script from the backend's
// /userscript/bili-archive.user.js and checks injection, playback takeover and the ArrayBuffer
// bridge on the simulated bilibili. Results go to test-results/tm-result.json; not a gate.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test'
import { NAS, ROOT, seedInfo } from '../e2e/env'
import { MESSAGE_RECORDER } from '../e2e/fixtures'
import { Sim } from '../e2e/sim/sim'

const EXT = resolve(ROOT, '../spikes/tampermonkey/data/tm-ext')
const RESULTS = join(ROOT, 'test-results')
const SCRIPT_URL = `${NAS}/userscript/bili-archive.user.js`
const CONNECT_LINE = '// @connect      127.0.0.1'

type Result = Record<string, unknown>

interface PageReport {
  badge: { source: string | null; title: string | null; warn: string | null }
  hello: { scriptsInDom: number; readyState: string; late: { playinfo: boolean; initialState: boolean } } | null
  arrayBufferMessages: number
  playurlSource: string | null
  currentTime: number
  errors: string[]
}

function launch(profile: string): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--disable-component-update',
      '--disable-background-networking',
      // Tampermonkey opens tampermonkey.net tabs before any route exists: nothing non-local resolves.
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
}

async function extensionId(ctx: BrowserContext): Promise<string> {
  for (let i = 0; i < 40 && ctx.serviceWorkers().length === 0; i++) await new Promise((r) => setTimeout(r, 250))
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 10_000 }))
  return new URL(sw.url()).host
}

async function allowUserScripts(ctx: BrowserContext, id: string): Promise<{ before: boolean; after: boolean }> {
  const page = await ctx.newPage()
  await page.goto(`chrome://extensions/?id=${id}`)
  const toggle = page.locator('#allow-user-scripts cr-toggle')
  await toggle.waitFor({ timeout: 10_000 })
  const state = () => toggle.evaluate((el) => (el as HTMLElement & { checked: boolean }).checked)
  const before = await state()
  if (!before) await toggle.click()
  await page.waitForTimeout(1000)
  const after = await state()
  await page.close()
  return { before, after }
}

/** Answers TM's @connect confirmation with "Always allow" (the test copy normally avoids it). */
function watchConnectPrompts(ctx: BrowserContext, id: string, result: Result): void {
  const prompts: string[] = []
  result.connectPrompts = prompts
  ctx.on('page', (page) => {
    void (async () => {
      await page.waitForLoadState('domcontentloaded').catch(() => undefined)
      if (!page.url().startsWith(`chrome-extension://${id}/`)) return
      const allow = page.locator('button, input[type=button]').filter({ hasText: /^Always allow$/ })
      const value = page.locator("input[value='Always allow']")
      const button = (await allow.count()) ? allow.first() : value.first()
      if (await button.isVisible({ timeout: 3000 }).catch(() => false)) {
        prompts.push(page.url().slice(0, 120))
        await button.click().catch(() => undefined)
      }
    })()
  })
}

/** The simulated bilibili, with the extension's own pages left alone. */
async function installSim(ctx: BrowserContext, sim: Sim): Promise<void> {
  await sim.install(ctx)
  await ctx.route(/^chrome-extension:\/\//, (route) => route.continue())
}

async function serveTestCopy(ctx: BrowserContext, result: Result): Promise<void> {
  const fetched: Result[] = []
  result.served = fetched
  await ctx.route(SCRIPT_URL, async (route) => {
    const response = await fetch(SCRIPT_URL)
    const text = await response.text()
    fetched.push({
      status: response.status,
      contentType: response.headers.get('content-type'),
      updateURL: /\/\/ @updateURL\s+(\S+)/.exec(text)?.[1] ?? null,
      bytes: text.length,
    })
    const body = text.replace(/^\/\/ @connect\s+\*$/m, (line) => `${CONNECT_LINE}\n${line}`)
    await route.fulfill({ status: response.status, contentType: 'text/javascript; charset=utf-8', body })
  })
}

async function install(ctx: BrowserContext, id: string, result: Result): Promise<boolean> {
  const asked = ctx.waitForEvent('page', { predicate: (p) => p.url().includes(`${id}/ask.html`), timeout: 20_000 })
  const page = await ctx.newPage()
  await page.goto(SCRIPT_URL, { timeout: 15_000 }).catch((e: Error) => (result.installNavigation = e.message.slice(0, 200)))
  const ask = await asked.catch(() => ctx.pages().find((p) => p.url().includes(`${id}/ask.html`)) ?? null)
  if (!ask) return false
  await ask.waitForLoadState('domcontentloaded')
  await ask.waitForTimeout(2000)
  await ask.screenshot({ path: join(RESULTS, 'tm-install-page.png') })
  result.installButtons = await ask.evaluate(() =>
    [...document.querySelectorAll('input[type=button], button, input[type=submit]')].map((b) => (b as HTMLInputElement).value || b.textContent),
  )
  const button = ask.locator("input[value='Install'], button:has-text('Install')").first()
  await button.click({ timeout: 15_000 })
  await ask.waitForEvent('close', { timeout: 10_000 }).catch(() => undefined)
  await page.close().catch(() => undefined)
  return true
}

async function configure(page: Page, token: string): Promise<void> {
  await page.getByRole('button', { name: '打开设置' }).click({ timeout: 15_000 })
  const form = page.getByRole('form', { name: 'Bili-Archive 设置' })
  await form.locator('input[name=baseUrl]').fill(NAS)
  await form.locator('input[name=token]').fill(token)
  await form.getByRole('button', { name: '保存' }).click()
  await expect(form.getByRole('status')).toHaveText('已保存，刷新页面后生效。')
}

async function report(page: Page): Promise<PageReport> {
  return page.evaluate(() => {
    const host = document.querySelector('bili-archive-ui')
    const badge = host?.shadowRoot?.querySelector<HTMLElement>('[data-testid=ba-badge]') ?? null
    const messages = (window as unknown as { __baTestMessages?: { text: string; isArrayBuffer: boolean }[] }).__baTestMessages ?? []
    const hello = messages
      .map((m) => {
        try {
          return JSON.parse(m.text) as { dir?: string; type?: string; data?: unknown }
        } catch {
          return null
        }
      })
      .find((m) => m?.dir === 'evt' && m.type === 'hello')
    const sim = (window as unknown as { __sim?: { playurlSource: string | null; errors: string[] } }).__sim
    const video = document.querySelector('video')
    return {
      badge: {
        source: badge?.dataset.source ?? null,
        title: badge?.title ?? null,
        warn: badge?.querySelector('.warn')?.textContent ?? null,
      },
      hello: (hello?.data as PageReport['hello']) ?? null,
      arrayBufferMessages: messages.filter((m) => m.isArrayBuffer).length,
      playurlSource: sim?.playurlSource ?? null,
      currentTime: video?.currentTime ?? 0,
      errors: sim?.errors ?? [],
    }
  })
}

async function openVideo(ctx: BrowserContext, sim: Sim, bvid: string): Promise<Page> {
  const page = await ctx.newPage()
  await page.goto(sim.url(bvid), { waitUntil: 'domcontentloaded' })
  return page
}

async function playReport(page: Page): Promise<PageReport> {
  await expect
    .poll(async () => (await report(page)).currentTime, { timeout: 30_000 })
    .toBeGreaterThan(0.5)
    .catch(() => undefined)
  return report(page)
}

test('real Tampermonkey: install from the backend, inject, take over playback', async () => {
  test.skip(!existsSync(join(EXT, 'manifest.json')), `unpacked Tampermonkey missing at ${EXT}`)
  const seed = seedInfo()
  const result: Result = { startedAt: new Date().toISOString(), display: process.env.DISPLAY ?? null }
  const profile = mkdtempSync(join(tmpdir(), 'bili-archive-tm-'))
  let ctx: BrowserContext | null = null
  try {
    ctx = await launch(profile)
    result.browser = ctx.browser()?.version() ?? 'persistent'
    const id = await extensionId(ctx)
    result.extensionId = id
    result.allowUserScripts = await allowUserScripts(ctx, id)
    const sim = await Sim.create(NAS, seed)
    await installSim(ctx, sim)
    await serveTestCopy(ctx, result)
    watchConnectPrompts(ctx, id, result)
    await ctx.addInitScript({ content: MESSAGE_RECORDER })
    result.installed = await install(ctx, id, result)
    expect(result.installed, 'Tampermonkey install page').toBe(true)

    const first = await openVideo(ctx, sim, seed.videos.main)
    result.firstLoad = await report(first)
    await configure(first, seed.token)
    await first.goto('about:blank')
    await first.waitForTimeout(500)
    sim.cdn.splice(0)
    await first.goto(sim.url(seed.videos.main), { waitUntil: 'domcontentloaded' })
    await expect.soft(first.getByTestId('ba-badge')).toHaveAttribute('data-source', 'nas', { timeout: 20_000 })
    const played = await playReport(first)
    result.takeover = { ...played, cdnRequests: [...sim.cdn], playurlApi: sim.api.filter((a) => a.includes('playurl')) }
    await first.screenshot({ path: join(RESULTS, 'tm-takeover.png') })
    expect.soft(played.currentTime, 'video plays').toBeGreaterThan(0.5)
    expect.soft(played.arrayBufferMessages, 'ArrayBuffer bridge messages').toBeGreaterThan(0)
    expect.soft(sim.cdn, 'media fetched through the GM proxy, not the CDN').toEqual([])

    const reloads: Result[] = []
    for (let i = 0; i < 3; i++) {
      await first.reload({ waitUntil: 'domcontentloaded' })
      await first.waitForTimeout(1500)
      const r = await report(first)
      reloads.push({ hello: r.hello, badge: r.badge.source, warn: r.badge.warn, playurlSource: r.playurlSource })
    }
    result.reloads = reloads

    const dead = await openVideo(ctx, sim, seed.videos.deleted)
    const banner = dead.getByTestId('ba-dead')
    await expect.soft(banner.getByRole('link', { name: '在 NAS 播放器中打开' })).toHaveAttribute('href', `${NAS}/watch/${seed.videos.deleted}`)
    result.deadBanner = await banner.textContent().catch(() => null)
    await dead.close()

    await ctx.close()
    ctx = await launch(profile)
    await installSim(ctx, sim)
    await ctx.addInitScript({ content: MESSAGE_RECORDER })
    const restarted = await openVideo(ctx, sim, seed.videos.main)
    await restarted.waitForTimeout(3000)
    result.afterRestart = await report(restarted)
    result.extensionTabs = ctx.pages().map((p) => p.url()).filter((u) => !u.startsWith('https://www.bilibili.com/'))
    result.tampermonkeyNetBlocked = sim.takeExternal((u) => /^https:\/\/([a-z0-9-]+\.)*tampermonkey\.net\//.test(u))
    result.external = sim.external
    result.unexpected = sim.unexpected
    expect.soft(sim.external, 'non-local requests').toEqual([])
  } catch (error) {
    result.error = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 1000) : String(error)
    throw error
  } finally {
    await ctx?.close().catch(() => undefined)
    rmSync(profile, { recursive: true, force: true })
    await mkdir(RESULTS, { recursive: true })
    writeFileSync(join(RESULTS, 'tm-result.json'), JSON.stringify(result, null, 2))
  }
})
