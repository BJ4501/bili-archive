import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { NAS, seedInfo, type SeedInfo } from './env'
import { Gm } from './gm'
import { Sim } from './sim/sim'

export interface ScriptConfig {
  baseUrl: string
  token: string
  mode: 'proxy' | 'direct'
  takeover: 'auto' | 'off'
  workerHook: boolean
  chunkMB: number
}

export interface OpenOptions {
  late?: boolean
  script?: boolean
}

export class Userscript {
  constructor(
    readonly gm: Gm,
    readonly sim: Sim,
    private readonly seed: SeedInfo,
  ) {
    gm.values.set('installNoticeDismissed', true)
  }

  configure(config: Partial<ScriptConfig> = {}): void {
    this.gm.values.set('config', {
      v: 1,
      baseUrl: NAS,
      token: this.seed.token,
      mode: 'proxy',
      takeover: 'auto',
      workerHook: true,
      chunkMB: 2,
      ...config,
    })
  }

  async open(page: Page, url: string, options: OpenOptions = {}): Promise<void> {
    const script = options.script ?? true
    this.sim.lateScript = script && options.late ? this.gm.script() : null
    if (script && !options.late) await this.gm.installEarly()
    else await this.gm.uninstall()
    await page.goto(url, { waitUntil: 'domcontentloaded' })
  }

  badge(page: Page): Locator {
    return page.getByTestId('ba-badge')
  }
}

export const MESSAGE_RECORDER = `(() => {
  const log = [];
  Object.defineProperty(window, '__baTestMessages', { value: log });
  const plain = (value) => JSON.stringify(value, (k, v) =>
    v instanceof ArrayBuffer ? { arrayBuffer: v.byteLength } : ArrayBuffer.isView(v) ? { view: v.byteLength } : v);
  window.addEventListener('message', (event) => {
    let text;
    try { text = plain(event.data); } catch (e) { text = String(event.data); }
    log.push({ text, isArrayBuffer: !!(event.data && event.data.buf instanceof ArrayBuffer) });
  }, true);
})();`

interface Fixtures {
  seed: SeedInfo
  sim: Sim
  gm: Gm
  us: Userscript
}

export const test = base.extend<Fixtures>({
  seed: async ({}, use) => {
    await use(seedInfo())
  },
  sim: [
    async ({ context, seed }, use) => {
      const sim = await Sim.create(NAS, seed)
      await sim.install(context)
      await use(sim)
      expect(sim.external, 'requests that reached the network for non-local hosts').toEqual([])
      expect(sim.unexpected, 'requests the simulated bilibili does not know').toEqual([])
    },
    { auto: true },
  ],
  gm: async ({ context }, use) => {
    await context.addInitScript({ content: MESSAGE_RECORDER })
    const gm = new Gm(context)
    await gm.expose()
    await use(gm)
    expect(gm.blocked, 'GM_xmlhttpRequest to hosts outside @connect').toEqual([])
  },
  us: async ({ gm, sim, seed }, use) => {
    await use(new Userscript(gm, sim, seed))
  },
})

export { expect }

export interface Leak {
  where: string
  sample: string
}

/** F-US-14: the token must not appear in page globals, the DOM (incl. open shadow roots and
 *  form values) or any postMessage payload. */
export async function findTokenLeaks(page: Page, token: string): Promise<Leak[]> {
  return page.evaluate((secret) => {
    const leaks: { where: string; sample: string }[] = []
    const check = (where: string, text: string | null | undefined) => {
      if (text && text.includes(secret)) leaks.push({ where, sample: text.slice(0, 200) })
    }
    const seen = new WeakSet<object>()
    const walk = (value: unknown, path: string, depth: number): void => {
      if (typeof value === 'string') return check(path, value)
      if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) return
      if (value instanceof Node || value === window) return
      seen.add(value)
      let keys: string[] = []
      try {
        keys = Object.getOwnPropertyNames(value)
      } catch {
        return
      }
      for (const key of keys.slice(0, 500)) {
        let child: unknown
        try {
          child = (value as Record<string, unknown>)[key]
        } catch {
          continue
        }
        walk(child, `${path}.${key}`, depth + 1)
      }
    }
    for (const key of Object.getOwnPropertyNames(window)) {
      let value: unknown
      try {
        value = (window as unknown as Record<string, unknown>)[key]
      } catch {
        continue
      }
      walk(value, `window.${key}`, 0)
    }
    const roots: (Document | ShadowRoot)[] = [document]
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i]!
      const html = root instanceof Document ? root.documentElement.outerHTML : root.innerHTML
      check(i === 0 ? 'document' : `shadow#${i}`, html)
      root.querySelectorAll('*').forEach((el) => {
        if (el.shadowRoot) roots.push(el.shadowRoot)
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) check(`value of <${el.tagName}>`, el.value)
      })
    }
    check('document.cookie', document.cookie)
    check('localStorage', JSON.stringify({ ...localStorage }))
    check('sessionStorage', JSON.stringify({ ...sessionStorage }))
    const messages = (window as unknown as { __baTestMessages?: { text: string }[] }).__baTestMessages ?? []
    messages.forEach((m, i) => check(`postMessage#${i}`, m.text))
    return leaks
  }, token)
}

export async function messages(page: Page): Promise<{ text: string; isArrayBuffer: boolean }[]> {
  return page.evaluate(() => (window as unknown as { __baTestMessages: { text: string; isArrayBuffer: boolean }[] }).__baTestMessages)
}
