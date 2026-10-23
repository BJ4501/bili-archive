// NAS access through GM_xmlhttpRequest only (F-US-2 proxy mode, F-US-14): the Bearer token is
// attached here and nowhere else.

import type { Config } from './config'
import { gmRequest, type HttpResult } from './gm'

const JSON_TIMEOUT_MS = 10_000
const MEDIA_TIMEOUT_MS = 60_000
const MEDIA_HEADERS = ['content-range', 'content-length', 'content-type', 'accept-ranges'] as const

export class NasError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'NasError'
  }
}

export interface Envelope<T> {
  code: number
  message: string
  data: T
}

export interface MediaResult {
  status: number
  headers: Record<string, string>
  buf: ArrayBuffer
}

export class NasClient {
  constructor(private readonly config: Pick<Config, 'baseUrl' | 'token'>) {}

  url(path: string, params: Record<string, string | number> = {}): string {
    const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()
    return `${this.config.baseUrl}${path}${query ? `?${query}` : ''}`
  }

  private send(
    url: string,
    responseType: 'text' | 'arraybuffer',
    headers: Record<string, string>,
    timeoutMs: number,
    method: 'GET' | 'POST' = 'GET',
  ) {
    return gmRequest({
      method,
      url,
      headers: { Authorization: `Bearer ${this.config.token}`, ...headers },
      responseType,
      timeoutMs,
    })
  }

  /** Parsed JSON body; `null` for 404 (not archived); throws NasError for other failures. */
  async raw(path: string, params: Record<string, string | number> = {}, method: 'GET' | 'POST' = 'GET'): Promise<unknown> {
    const result = await this.send(this.url(path, params), 'text', {}, JSON_TIMEOUT_MS, method)
    if (result.status === 404) return null
    if (result.status !== 200 && result.status !== 202) throw new NasError(result.status, statusMessage(result))
    try {
      return JSON.parse(String(result.body)) as unknown
    } catch {
      throw new NasError(result.status, 'NAS 返回的不是 JSON')
    }
  }

  /** `{code, message, ttl, data}` answer; `null` for 404. */
  async json<T>(path: string, params: Record<string, string | number>, method: 'GET' | 'POST' = 'GET'): Promise<Envelope<T> | null> {
    const parsed = await this.raw(path, params, method)
    if (parsed === null) return null
    if (!isEnvelope<T>(parsed) || parsed.code !== 0) throw new NasError(200, 'NAS 响应格式不正确')
    return parsed
  }

  /** Binary answer (danmaku protobuf): 200 with bytes, 304 empty, `null` for 404. */
  async binary(path: string, params: Record<string, string | number>): Promise<{ status: 200 | 304; buf: ArrayBuffer } | null> {
    const result = await this.send(this.url(path, params), 'arraybuffer', {}, JSON_TIMEOUT_MS)
    if (result.status === 404) return null
    if (result.status === 304) return { status: 304, buf: new ArrayBuffer(0) }
    if (result.status !== 200) throw new NasError(result.status, statusMessage(result))
    if (!(result.body instanceof ArrayBuffer)) throw new NasError(result.status, 'NAS 响应不是二进制')
    return { status: 200, buf: result.body }
  }

  async media(trackId: number, range: string | null): Promise<MediaResult> {
    const headers: Record<string, string> = range ? { Range: range } : {}
    const result = await this.send(this.url(`/media/track/${trackId}`), 'arraybuffer', headers, MEDIA_TIMEOUT_MS)
    if (!(result.body instanceof ArrayBuffer)) throw new NasError(result.status, 'NAS 媒体响应不是二进制')
    const picked: Record<string, string> = {}
    for (const name of MEDIA_HEADERS) {
      const value = result.headers[name]
      if (value !== undefined) picked[name] = value
    }
    return { status: result.status, headers: picked, buf: result.body }
  }
}

function isEnvelope<T>(value: unknown): value is Envelope<T> {
  return typeof value === 'object' && value !== null && typeof (value as { code?: unknown }).code === 'number'
}

function statusMessage(result: HttpResult): string {
  if (result.status === 401) return 'Token 无效或已撤销'
  if (result.status === 403) return 'Token 权限不足'
  return `NAS HTTP ${result.status}`
}
