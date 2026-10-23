// Baseline GM shim (PRD §7): the built userscript runs inside
// (function(GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_registerMenuCommand, unsafeWindow){…})
// with GM_xmlhttpRequest backed by Node fetch through exposeBinding (only 127.0.0.1/localhost,
// like @connect), and in-memory GM storage mirrored to the test.

import { readFileSync } from 'node:fs'
import type { BrowserContext, Page } from '@playwright/test'
import { USERSCRIPT } from './env'

const XHR_BINDING = '__baGmXhr'
const STORE_BINDING = '__baGmStore'
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost'])

interface XhrRequest {
  method: string
  url: string
  headers: Record<string, string>
  data: string | null
  responseType: string
}

interface XhrResult {
  status: number
  statusText: string
  headers: string
  finalUrl: string
  b64: string | null
  text: string | null
}

export interface GmRecord {
  method: string
  url: string
  headers: Record<string, string>
  status: number | 'blocked' | 'error'
}

function shimSource(product: string, values: Record<string, unknown>): string {
  return `(() => {
  if (document.currentScript) document.currentScript.remove();
  const xhrBinding = window.${XHR_BINDING};
  const storeBinding = window.${STORE_BINDING};
  try { delete window.${XHR_BINDING}; delete window.${STORE_BINDING}; } catch (e) {}
  const values = new Map(Object.entries(${JSON.stringify(values)}));
  const menu = [];
  const GM_getValue = (key, fallback) => (values.has(key) ? structuredClone(values.get(key)) : fallback);
  const GM_setValue = (key, value) => { values.set(key, structuredClone(value)); storeBinding(key, value); };
  const GM_registerMenuCommand = (name, callback) => { menu.push({ name, callback }); return menu.length; };
  Object.defineProperty(window, '__baGmMenu', { value: Object.freeze({
    names: () => menu.map((m) => m.name),
    click: (name) => { const item = menu.find((m) => m.name === name); if (!item) throw new Error('no menu ' + name); item.callback(); },
  }) });
  const decode = (b64) => { const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8.buffer; };
  const GM_xmlhttpRequest = (details) => {
    let aborted = false;
    const request = { method: details.method || 'GET', url: details.url, headers: details.headers || {}, data: details.data ?? null, responseType: details.responseType || 'text' };
    xhrBinding(request).then((r) => {
      if (aborted) return;
      if (r.status === 0) { details.onerror && details.onerror({ error: r.statusText }); return; }
      const response = r.b64 !== null ? decode(r.b64) : r.text;
      details.onload && details.onload({ status: r.status, statusText: r.statusText, responseHeaders: r.headers, response, responseText: r.text ?? undefined, finalUrl: r.finalUrl });
    }, (e) => { if (!aborted) details.onerror && details.onerror({ error: String(e) }); });
    return { abort() { aborted = true; details.onabort && details.onabort(); } };
  };
  (function (GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_registerMenuCommand, unsafeWindow) {
${product}
  })(GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_registerMenuCommand, window);
})();`
}

async function perform(request: XhrRequest): Promise<XhrResult> {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.data ?? undefined,
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  })
  const headers = [...response.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\r\n')
  const buf = Buffer.from(await response.arrayBuffer())
  const binary = request.responseType === 'arraybuffer'
  return {
    status: response.status,
    statusText: response.statusText,
    headers,
    finalUrl: response.url,
    b64: binary ? buf.toString('base64') : null,
    text: binary ? null : buf.toString('utf-8'),
  }
}

export class Gm {
  readonly values = new Map<string, unknown>()
  readonly requests: GmRecord[] = []
  readonly blocked: string[] = []
  private readonly delays: { match: RegExp; ms: number }[] = []
  private readonly product = readFileSync(USERSCRIPT, 'utf-8')
  private disposable: { dispose(): Promise<void> } | null = null
  private reinstall: Promise<void> = Promise.resolve()

  constructor(private readonly context: BrowserContext) {}

  async expose(): Promise<void> {
    await this.context.exposeBinding(XHR_BINDING, async (_source, request: XhrRequest) => {
      const url = new URL(request.url)
      if (!ALLOWED_HOSTS.has(url.hostname)) {
        this.blocked.push(request.url)
        this.requests.push({ method: request.method, url: request.url, headers: request.headers, status: 'blocked' })
        return { status: 0, statusText: `@connect refused ${url.hostname}`, headers: '', finalUrl: request.url, b64: null, text: null }
      }
      const delay = this.delays.find((d) => d.match.test(request.url))
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay.ms))
      try {
        const result = await perform(request)
        this.requests.push({ method: request.method, url: request.url, headers: request.headers, status: result.status })
        return result
      } catch (error) {
        this.requests.push({ method: request.method, url: request.url, headers: request.headers, status: 'error' })
        return { status: 0, statusText: String(error), headers: '', finalUrl: request.url, b64: null, text: null }
      }
    })
    await this.context.exposeBinding(STORE_BINDING, (_source, key: string, value: unknown) => {
      this.values.set(key, value)
      // GM storage outlives the document: the next navigation (e.g. a client-side jump) sees it.
      if (this.disposable) this.reinstall = this.reinstall.then(() => this.installEarly())
      return this.reinstall
    })
  }

  /** Holds GM requests whose URL matches before they are performed (slow NAS). */
  delay(match: RegExp, ms: number): void {
    this.delays.push({ match, ms })
  }

  /** Shim + build output for the current GM storage. */
  script(): string {
    return shimSource(this.product, Object.fromEntries(this.values))
  }

  /** Register as an init script (document-start); call again before each navigation. */
  async installEarly(): Promise<void> {
    await this.disposable?.dispose()
    this.disposable = await this.context.addInitScript({ content: this.script() })
  }

  async uninstall(): Promise<void> {
    await this.disposable?.dispose()
    this.disposable = null
  }

  menu(page: Page): Promise<string[]> {
    return page.evaluate(() => (window as unknown as { __baGmMenu: { names(): string[] } }).__baGmMenu.names())
  }

  click(page: Page, name: string): Promise<void> {
    return page.evaluate((n) => (window as unknown as { __baGmMenu: { click(n: string): void } }).__baGmMenu.click(n), name)
  }
}
