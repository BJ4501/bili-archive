// F-US-2: script configuration kept in GM storage. The token never leaves the sandbox.

export const CONFIG_KEY = 'config'
export const NOTICE_KEY = 'installNoticeDismissed'
const CONFIG_VERSION = 1
export const CHUNK_MB = { min: 1, max: 16, default: 2 } as const

export type MediaMode = 'proxy' | 'direct'
export type Takeover = 'auto' | 'off'

export interface Config {
  baseUrl: string
  token: string
  mode: MediaMode
  takeover: Takeover
  workerHook: boolean
  chunkMB: number
}

export interface StoredConfig extends Config {
  v: number
}

export const DEFAULT_CONFIG: Readonly<Config> = {
  baseUrl: '',
  token: '',
  mode: 'proxy',
  takeover: 'auto',
  workerHook: true,
  chunkMB: CHUNK_MB.default,
}

export function normalizeBaseUrl(value: string): string | null {
  const text = value.trim()
  if (!text) return ''
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
  if (url.search || url.hash) return null
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

export function parseChunkMB(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n >= CHUNK_MB.min && n <= CHUNK_MB.max ? n : null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseConfig(raw: unknown): Config {
  const value = isRecord(raw) ? raw : {}
  const baseUrl = typeof value.baseUrl === 'string' ? normalizeBaseUrl(value.baseUrl) : ''
  return {
    baseUrl: baseUrl ?? '',
    token: typeof value.token === 'string' ? value.token.trim() : '',
    mode: value.mode === 'direct' ? 'direct' : 'proxy',
    takeover: value.takeover === 'off' ? 'off' : 'auto',
    workerHook: typeof value.workerHook === 'boolean' ? value.workerHook : DEFAULT_CONFIG.workerHook,
    chunkMB: parseChunkMB(value.chunkMB) ?? DEFAULT_CONFIG.chunkMB,
  }
}

export function serializeConfig(config: Config): StoredConfig {
  return { v: CONFIG_VERSION, ...parseConfig(config) }
}

export function isConfigured(config: Config): boolean {
  return config.baseUrl !== '' && config.token !== ''
}

export function isActive(config: Config): boolean {
  return isConfigured(config) && config.takeover === 'auto'
}

export interface PublicConfig {
  baseUrl: string
  tokenSet: boolean
  mode: MediaMode
  takeover: Takeover
  workerHook: boolean
  chunkMB: number
}

export function publicConfig(config: Config): PublicConfig {
  const { token, ...rest } = config
  return { ...rest, tokenSet: token !== '' }
}

export interface ConfigForm {
  baseUrl: string
  token: string
  clearToken: boolean
  mode: string
  takeover: string
  workerHook: boolean
  chunkMB: string
}

export type FormResult = { ok: true; config: Config } | { ok: false; error: string }

export function applyForm(current: Config, form: ConfigForm): FormResult {
  const baseUrl = normalizeBaseUrl(form.baseUrl)
  if (baseUrl === null) return { ok: false, error: 'NAS 服务地址必须是 http:// 或 https:// 开头、不带参数的地址' }
  if (form.mode !== 'proxy' && form.mode !== 'direct') return { ok: false, error: '媒体模式无效' }
  if (form.takeover !== 'auto' && form.takeover !== 'off') return { ok: false, error: '接管开关无效' }
  const chunkMB = parseChunkMB(form.chunkMB)
  if (chunkMB === null) return { ok: false, error: `代拉分块必须是 ${CHUNK_MB.min}–${CHUNK_MB.max} 之间的整数（MB）` }
  const typed = form.token.trim()
  if (/\s/.test(typed)) return { ok: false, error: 'Token 不能包含空白字符' }
  const token = form.clearToken ? '' : typed || current.token
  return {
    ok: true,
    config: { baseUrl, token, mode: form.mode, takeover: form.takeover, workerHook: form.workerHook, chunkMB },
  }
}
