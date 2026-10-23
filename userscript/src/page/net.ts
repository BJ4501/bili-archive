// Page-side request takeover (F-US-4/5/6, rules from F-US-13). A request whose rule has a
// handler is held until the handler answers: an Answer is delivered as a synthetic XHR/fetch
// response, `null` sends the original request, a rejection becomes a network error.
// Written against `globalThis` so the worker hook can reuse it.

import { classifyUrl, type RuleName } from '../shared/rules'

export interface Counter {
  count(rule: RuleName, field: 'hit' | 'pass' | 'invalid'): void
  error(where: string, error: unknown): void
}

export interface NetRequest {
  rule: RuleName
  url: string
  method: string
  range: string | null
}

export interface Answer {
  status: number
  headers: Record<string, string>
  body: ArrayBuffer | string
}

export type Handler = (request: NetRequest) => Promise<Answer | null> | null
export type Handlers = Partial<Record<RuleName, Handler>>

const STATUS_TEXT: Record<number, string> = { 200: 'OK', 206: 'Partial Content', 304: 'Not Modified', 404: 'Not Found' }
const NULL_BODY = new Set([204, 205, 304])

export function absoluteUrl(input: string | URL): string {
  try {
    return new URL(input, globalThis.location?.href).href
  } catch {
    return String(input)
  }
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url
  return absoluteUrl(input as string | URL)
}

function prepare(counter: Counter, handlers: Handlers, url: string, method: string, range: string | null) {
  const rule = classifyUrl(url)
  if (!rule) return null
  counter.count(rule, 'hit')
  const handler = handlers[rule]
  let pending: Promise<Answer | null> | null = null
  try {
    pending = handler && method.toUpperCase() === 'GET' ? handler({ rule, url, method, range }) : null
  } catch (error) {
    counter.error(`handler:${rule}`, error)
  }
  if (!pending) counter.count(rule, 'pass')
  return pending && { rule, pending }
}

function passOnly(counter: Counter, url: string): null {
  const rule = classifyUrl(url)
  if (rule) {
    counter.count(rule, 'hit')
    counter.count(rule, 'pass')
  }
  return null
}

const encode = (body: ArrayBuffer | string): ArrayBuffer =>
  typeof body === 'string' ? new TextEncoder().encode(body).buffer : body
const decode = (body: ArrayBuffer | string): string => (typeof body === 'string' ? body : new TextDecoder().decode(body))

function lowerHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
}

export function hookFetch(counter: Counter, handlers: Handlers): void {
  const original = globalThis.fetch
  if (typeof original !== 'function') return
  globalThis.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const request = typeof Request !== 'undefined' && input instanceof Request ? input : null
    const method = init?.method ?? request?.method ?? 'GET'
    let range: string | null = null
    try {
      range = new Headers(init?.headers ?? request?.headers).get('range')
    } catch {
      range = null
    }
    const url = requestUrl(input)
    const taken = prepare(counter, handlers, url, method, range)
    if (!taken) return original.call(this, input, init)
    const signal = init?.signal ?? request?.signal
    return taken.pending.then(
      (answer) => {
        if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
        if (!answer) {
          counter.count(taken.rule, 'pass')
          return original.call(this, input, init)
        }
        const response = new Response(NULL_BODY.has(answer.status) ? null : answer.body, {
          status: answer.status,
          statusText: STATUS_TEXT[answer.status] ?? '',
          headers: answer.headers,
        })
        Object.defineProperty(response, 'url', { value: url })
        return response
      },
      (error: unknown) => {
        counter.error(`fetch:${taken.rule}`, error)
        throw new TypeError('Failed to fetch')
      },
    )
  } as typeof globalThis.fetch
}

interface XhrMeta {
  method: string
  url: string
  async: boolean
  range: string | null
}

function responseBody(xhr: XMLHttpRequest, body: ArrayBuffer | string): unknown {
  switch (xhr.responseType) {
    case 'arraybuffer':
      return encode(body)
    case 'blob':
      return new Blob([encode(body)])
    case 'json':
      try {
        return JSON.parse(decode(body))
      } catch {
        return null
      }
    case 'document':
      return null
    default:
      return decode(body)
  }
}

function define(xhr: XMLHttpRequest, values: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(xhr, name, { configurable: true, get: () => value })
  }
}

function fire(xhr: XMLHttpRequest, names: string[], loaded: number): void {
  for (const name of names) {
    const event =
      name === 'readystatechange'
        ? new Event(name)
        : new ProgressEvent(name, { lengthComputable: true, loaded, total: loaded })
    xhr.dispatchEvent(event)
  }
}

function deliver(xhr: XMLHttpRequest, meta: XhrMeta, answer: Answer): void {
  const headers = lowerHeaders(answer.headers)
  const text = Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n')
  const size = typeof answer.body === 'string' ? answer.body.length : answer.body.byteLength
  const response = responseBody(xhr, answer.body)
  const isText = xhr.responseType === '' || xhr.responseType === 'text'
  define(xhr, {
    readyState: 4,
    status: answer.status,
    statusText: STATUS_TEXT[answer.status] ?? '',
    response,
    responseURL: meta.url,
    ...(isText ? { responseText: response } : {}),
  })
  Object.defineProperty(xhr, 'getResponseHeader', {
    configurable: true,
    value: (name: string) => headers[String(name).toLowerCase()] ?? null,
  })
  Object.defineProperty(xhr, 'getAllResponseHeaders', { configurable: true, value: () => (text ? `${text}\r\n` : '') })
  fire(xhr, ['readystatechange', 'progress', 'load', 'loadend'], size)
}

function failXhr(xhr: XMLHttpRequest, kind: 'error' | 'abort'): void {
  define(xhr, { readyState: 4, status: 0, statusText: '', response: null, responseURL: '' })
  fire(xhr, ['readystatechange', kind, 'loadend'], 0)
  define(xhr, { readyState: kind === 'abort' ? 0 : 4 })
}

export function hookXhr(counter: Counter, handlers: Handlers): void {
  if (typeof XMLHttpRequest === 'undefined') return
  const proto = XMLHttpRequest.prototype
  const { open, send, setRequestHeader } = proto
  const metas = new WeakMap<XMLHttpRequest, XhrMeta>()
  proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    metas.set(this, {
      method: String(args[0]),
      url: absoluteUrl(args[1] as string | URL),
      async: args[2] !== false,
      range: null,
    })
    return (open as (...a: unknown[]) => void).apply(this, args)
  } as typeof proto.open
  proto.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const meta = metas.get(this)
    if (meta && String(name).toLowerCase() === 'range') meta.range = String(value)
    return setRequestHeader.call(this, name, value)
  }
  proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const meta = metas.get(this)
    if (!meta) return send.call(this, body)
    const taken = meta.async ? prepare(counter, handlers, meta.url, meta.method, meta.range) : passOnly(counter, meta.url)
    if (!taken) return send.call(this, body)
    let aborted = false
    Object.defineProperty(this, 'abort', {
      configurable: true,
      value: () => {
        if (aborted) return
        aborted = true
        failXhr(this, 'abort')
      },
    })
    taken.pending.then(
      (answer) => {
        if (aborted) return
        delete (this as unknown as Record<string, unknown>).abort
        if (answer) return deliver(this, meta, answer)
        counter.count(taken.rule, 'pass')
        send.call(this, body)
      },
      (error: unknown) => {
        if (aborted) return
        counter.error(`xhr:${taken.rule}`, error)
        aborted = true
        failXhr(this, 'error')
      },
    )
  }
}
