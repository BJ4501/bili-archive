// Baseline smoke tests: the built userscript under the GM shim on the simulated bilibili.
import type { Page } from '@playwright/test'
import { NAS } from './env'
import { expect, findTokenLeaks, messages, test } from './fixtures'

interface Diagnostics {
  script: { version: string; rules: string }
  config: { baseUrl: string; tokenSet: boolean; mode: string }
  injection: {
    sandboxScriptsInDom: number
    pageInjected: boolean | null
    pageScriptsInDom: number | null
    lateInjection: boolean
  }
  bvid: string | null
  lookup: { state: string } | null
  rules: Record<string, { hit: number; pass: number; invalid: number }>
  observed: { worker: string[] } | null
  errors: { where: string; message: string }[]
}

const simState = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sim: { playurlSource: string; state: string } }).__sim)
const currentTime = (page: Page): Promise<number> => page.locator('#v').evaluate((v: HTMLVideoElement) => v.currentTime)

async function diagnostics(page: Page, gm: { click(page: Page, name: string): Promise<void> }): Promise<Diagnostics> {
  await gm.click(page, '复制诊断信息')
  const text = await page.getByRole('dialog', { name: '诊断信息' }).locator('textarea').inputValue()
  await page.getByRole('dialog', { name: '诊断信息' }).getByRole('button', { name: '关闭' }).click()
  return JSON.parse(text) as Diagnostics
}

test('unconfigured script injects, shows its badge and passes everything through', async ({ page, us, gm, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'unconfigured')
  await expect(us.badge(page)).toContainText('未配置')
  expect(await gm.menu(page)).toEqual(['设置', '复制诊断信息'])
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  expect((await simState(page)).playurlSource).toBe('playinfo')
  await expect(page).toHaveTitle(/^（模拟）/)
  await expect(page.locator('bili-comments').locator('.r').first()).toContainText('（模拟）原站评论')
  expect(gm.requests).toEqual([])
  const diag = await diagnostics(page, gm)
  expect(diag.injection).toMatchObject({ pageInjected: true, sandboxScriptsInDom: 0, lateInjection: false })
  expect(diag.config).toMatchObject({ baseUrl: '', tokenSet: false })
  expect(diag.rules).toEqual({})
  expect(diag.errors).toEqual([])
})

test('configured script looks up an archived video and shows NAS without leaking the token', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await expect(us.badge(page)).toContainText('NAS')
  await expect(us.badge(page)).toHaveAttribute('title', /document\.scripts\.length = 0/)
  const lookup = gm.requests.find((r) => r.url.includes('/compat/lookup'))
  expect(lookup).toMatchObject({ url: `${NAS}/compat/lookup?bvid=${seed.videos.main}`, status: 200 })
  expect(lookup?.headers.Authorization).toBe(`Bearer ${seed.token}`)
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  await expect.poll(async () => Object.keys((await diagnostics(page, gm)).rules).sort()).toEqual(
    ['dmSeg', 'playerV2', 'playurl', 'replyMain', 'subtitle', 'track', 'view'].sort(),
  )
  const diag = await diagnostics(page, gm)
  expect(diag.rules.view).toEqual({ hit: 1, pass: 0, invalid: 0 })
  expect(diag.lookup).toEqual({ state: 'archived' })
  expect(diag.config).toMatchObject({ baseUrl: NAS, tokenSet: true, mode: 'proxy' })
  expect(diag.script.version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(JSON.stringify(diag)).not.toContain(seed.token)
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
  const hello = (await messages(page)).find((m) => m.text.includes('"type":"hello"'))
  expect(hello).toBeTruthy()
})

test('unarchived video and revoked token fall back to bilibili', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.unarchived.bvid))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'bili')
  await expect(us.badge(page)).toHaveAttribute('title', /NAS 未收录/)
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  us.configure({ token: seed.revoked_token })
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'error')
  await expect(us.badge(page)).toHaveAttribute('title', /Token 无效或已撤销/)
  expect(await findTokenLeaks(page, seed.revoked_token)).toEqual([])
})

test('takeover off keeps bilibili and makes no NAS requests', async ({ page, us, gm, sim, seed }) => {
  us.configure({ takeover: 'off' })
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'off')
  await expect.poll(() => currentTime(page), { timeout: 15_000 }).toBeGreaterThan(0.5)
  expect(gm.requests).toEqual([])
})

test('settings panel saves the config to GM storage and never shows the token', async ({ page, us, gm, sim, seed }) => {
  await us.open(page, sim.url(seed.videos.main))
  await gm.click(page, '设置')
  const panel = page.getByRole('form', { name: 'Bili-Archive 设置' })
  await panel.getByLabel('NAS 服务地址').fill('nas.local')
  await panel.getByRole('button', { name: '保存' }).click()
  await expect(panel.locator('.msg')).toContainText('NAS 服务地址')
  await panel.getByLabel('NAS 服务地址').fill(`${NAS}/`)
  await panel.getByLabel('API Token').fill(seed.token)
  await panel.getByLabel('媒体模式').selectOption('direct')
  await panel.getByLabel('Worker hook').uncheck()
  await panel.getByLabel('代拉分块').fill('0')
  await panel.getByRole('button', { name: '保存' }).click()
  await expect(panel.locator('.msg')).toContainText('代拉分块')
  await panel.getByLabel('API Token').fill(seed.token)
  await panel.getByLabel('代拉分块').fill('4')
  await panel.getByRole('button', { name: '保存' }).click()
  await expect(panel.locator('.msg')).toHaveText('已保存，刷新页面后生效。')
  await expect(panel.getByLabel('API Token')).toHaveValue('')
  await expect(panel.getByLabel('API Token')).toHaveAttribute('placeholder', '已设置（留空保持不变）')
  expect(gm.values.get('config')).toEqual({
    v: 1,
    baseUrl: NAS,
    token: seed.token,
    mode: 'direct',
    takeover: 'auto',
    workerHook: false,
    chunkMB: 4,
  })
  expect(await findTokenLeaks(page, seed.token)).toEqual([])

  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  await us.badge(page).click()
  const reopened = page.getByRole('form', { name: 'Bili-Archive 设置' })
  await expect(reopened.getByLabel('NAS 服务地址')).toHaveValue(NAS)
  await expect(reopened.getByLabel('API Token')).toHaveValue('')
  await expect(reopened.getByLabel('媒体模式')).toHaveValue('direct')
  await expect(reopened.getByLabel('代拉分块')).toHaveValue('4')
  await reopened.getByLabel('清除已保存的 Token').check()
  await reopened.getByRole('button', { name: '保存' }).click()
  await expect(reopened.locator('.msg')).toHaveText('已保存，刷新页面后生效。')
  expect(gm.values.get('config')).toMatchObject({ token: '' })
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})

test('first install shows the allow-user-scripts notice once', async ({ page, us, gm, sim, seed }) => {
  gm.values.delete('installNoticeDismissed')
  await us.open(page, sim.url(seed.videos.main))
  const notice = page.getByRole('dialog', { name: 'Bili-Archive 已安装' })
  await expect(notice).toContainText('允许用户脚本')
  await notice.getByRole('button', { name: '知道了' }).click()
  await expect(notice).toBeHidden()
  expect(gm.values.get('installNoticeDismissed')).toBe(true)
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Bili-Archive 已安装' })).toBeHidden()
})

test('late injection after the inline init scripts warns that takeover may be incomplete', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main), { late: true })
  await expect(us.badge(page)).toHaveAttribute('data-warn', 'true')
  await expect(us.badge(page)).toContainText('接管可能不完整')
  const diag = await diagnostics(page, gm)
  expect(diag.injection.lateInjection).toBe(true)
  expect(diag.injection.pageInjected).toBe(true)
  expect(diag.injection.sandboxScriptsInDom).toBeGreaterThan(0)
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})

test('a CSP that blocks inline scripts is reported as an injection failure', async ({ page, us, gm, sim, seed }) => {
  us.configure()
  await page.route(sim.url(seed.videos.main), (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: { 'content-security-policy': "script-src https://www.bilibili.com 'unsafe-eval'" },
      body: sim.html(`/video/${seed.videos.main}/`, new URLSearchParams()),
    }),
  )
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toContainText('页面脚本注入失败')
  const diag = await diagnostics(page, gm)
  expect(diag.injection.pageInjected).toBe(false)
  expect(diag.errors.map((e) => e.where)).toContain('inject')
})

test('bridge answers only valid requests on its channel and transfers ArrayBuffers', async ({ page, us, sim, seed }) => {
  us.configure()
  await us.open(page, sim.url(seed.videos.main))
  await expect(us.badge(page)).toHaveAttribute('data-source', 'nas')
  const hello = (await messages(page)).find((m) => m.text.includes('"type":"hello"'))!
  const chan = (JSON.parse(hello.text) as { chan: string }).chan
  expect(chan).toMatch(/^[0-9a-f]{32}$/)
  const trackId = Number(/\/sim\/(\d+)\.m4s/.exec(String((sim.playurl(Number(seed.cids.main_p1)).dash as { video: { baseUrl: string }[] }).video[0]!.baseUrl))![1])

  const results = await page.evaluate(
    async ({ chan, bvid, trackId }) => {
      const ask = (message: Record<string, unknown>) =>
        new Promise<unknown>((resolve) => {
          const id = message.id
          const onMessage = (event: MessageEvent) => {
            const d = event.data as Record<string, unknown> | null
            if (d && d.dir === 'res' && d.id === id && d.chan === message.chan) {
              window.removeEventListener('message', onMessage)
              const buf = d.buf
              resolve({
                ok: d.ok,
                data: d.data,
                error: d.error,
                isArrayBuffer: buf instanceof ArrayBuffer,
                firstBox: buf instanceof ArrayBuffer ? String.fromCharCode(...new Uint8Array(buf, 4, 4)) : null,
              })
            }
          }
          window.addEventListener('message', onMessage)
          window.postMessage(message, location.origin)
          setTimeout(() => {
            window.removeEventListener('message', onMessage)
            resolve('no answer')
          }, 1500)
        })
      const base = { ns: 'bili-archive', chan, dir: 'req' }
      return {
        lookup: await ask({ ...base, id: 9001, op: 'lookup', args: { bvid } }),
        track: await ask({ ...base, id: 9002, op: 'track', args: { id: trackId, range: 'bytes=0-1023' } }),
        wrongChannel: await ask({ ...base, chan: 'f'.repeat(32), id: 9003, op: 'lookup', args: { bvid } }),
        unknownOp: await ask({ ...base, id: 9004, op: 'fetch', args: { url: 'http://127.0.0.1/' } }),
        badArgs: await ask({ ...base, id: 9005, op: 'track', args: { id: trackId, range: 'bytes=0-1\r\nX: y' } }),
      }
    },
    { chan, bvid: seed.videos.main, trackId },
  )
  expect(results.lookup).toMatchObject({ ok: true, data: { state: 'archived', data: { bvid: seed.videos.main } } })
  expect(results.track).toMatchObject({
    ok: true,
    isArrayBuffer: true,
    firstBox: 'ftyp',
    data: { status: 206, headers: { 'content-range': expect.stringMatching(/^bytes 0-1023\//) } },
  })
  expect(results.wrongChannel).toBe('no answer')
  expect(results.unknownOp).toBe('no answer')
  expect(results.badArgs).toBe('no answer')
  expect(await findTokenLeaks(page, seed.token)).toEqual([])
})

test('the backend serves the built userscript with its update URL', async ({ request }) => {
  const response = await request.get(`${NAS}/userscript/bili-archive.user.js`)
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toBe('application/javascript; charset=utf-8')
  const text = await response.text()
  expect(text).toContain(`// @updateURL    ${NAS}/userscript/bili-archive.user.js`)
  expect(text).toContain(`// @downloadURL  ${NAS}/userscript/bili-archive.user.js`)
  for (const line of [
    '// @match        https://www.bilibili.com/video/*',
    '// @match        https://www.bilibili.com/list/*',
    '// @match        https://www.bilibili.com/404*',
    '// @run-at       document-start',
    '// @grant        unsafeWindow',
    '// @grant        GM_xmlhttpRequest',
    '// @grant        GM_getValue',
    '// @grant        GM_setValue',
    '// @grant        GM_registerMenuCommand',
    '// @connect      *',
  ]) {
    expect(text).toContain(line)
  }
})
