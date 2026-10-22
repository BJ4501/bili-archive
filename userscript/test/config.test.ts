import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONFIG,
  applyForm,
  isActive,
  isConfigured,
  normalizeBaseUrl,
  parseConfig,
  publicConfig,
  serializeConfig,
  type Config,
  type ConfigForm,
} from '../src/sandbox/config'

const configured: Config = {
  baseUrl: 'http://192.168.1.10:8686',
  token: 'ba_secret',
  mode: 'proxy',
  takeover: 'auto',
  workerHook: true,
  chunkMB: 2,
}
const form = (extra: Partial<ConfigForm> = {}): ConfigForm => ({
  baseUrl: 'https://nas.example/',
  token: '',
  clearToken: false,
  mode: 'proxy',
  takeover: 'auto',
  workerHook: true,
  chunkMB: '2',
  ...extra,
})

describe('normalizeBaseUrl', () => {
  it.each([
    ['http://192.168.1.10:8686/', 'http://192.168.1.10:8686'],
    ['  https://nas.example  ', 'https://nas.example'],
    ['https://nas.example/archive//', 'https://nas.example/archive'],
    ['HTTPS://NAS.Example', 'https://nas.example'],
    ['', ''],
  ])('%s -> %s', (input, output) => {
    expect(normalizeBaseUrl(input)).toBe(output)
  })

  it.each(['nas.local', 'ftp://nas', 'javascript:alert(1)', 'https://u:p@nas', 'https://nas/?x=1', 'https://nas/#a'])(
    'rejects %s',
    (input) => {
      expect(normalizeBaseUrl(input)).toBeNull()
    },
  )
})

describe('parseConfig / serializeConfig', () => {
  it('fills defaults for missing or broken storage', () => {
    expect(parseConfig(undefined)).toEqual(DEFAULT_CONFIG)
    expect(parseConfig('garbage')).toEqual(DEFAULT_CONFIG)
    expect(parseConfig({ mode: 'weird', takeover: 1, workerHook: 'yes', baseUrl: 'ftp://x', chunkMB: 0.5 })).toEqual(DEFAULT_CONFIG)
    expect(parseConfig({ chunkMB: 17 }).chunkMB).toBe(2)
    expect(parseConfig({ chunkMB: 4 }).chunkMB).toBe(4)
  })

  it('round-trips through storage', () => {
    const stored = serializeConfig({ ...configured, mode: 'direct', takeover: 'off', workerHook: false, chunkMB: 4 })
    expect(stored).toEqual({ v: 1, ...configured, mode: 'direct', takeover: 'off', workerHook: false, chunkMB: 4 })
    expect(parseConfig(JSON.parse(JSON.stringify(stored)))).toEqual({
      ...configured,
      mode: 'direct',
      takeover: 'off',
      workerHook: false,
      chunkMB: 4,
    })
  })

  it('normalizes on the way in', () => {
    expect(parseConfig({ baseUrl: 'http://nas:8686/', token: ' t ' })).toMatchObject({
      baseUrl: 'http://nas:8686',
      token: 't',
    })
  })
})

describe('state helpers', () => {
  it('needs both address and token', () => {
    expect(isConfigured(configured)).toBe(true)
    expect(isConfigured({ ...configured, token: '' })).toBe(false)
    expect(isConfigured({ ...configured, baseUrl: '' })).toBe(false)
    expect(isActive(configured)).toBe(true)
    expect(isActive({ ...configured, takeover: 'off' })).toBe(false)
  })

  it('never exposes the token publicly', () => {
    const pub = publicConfig(configured)
    expect(pub).toEqual({ baseUrl: configured.baseUrl, tokenSet: true, mode: 'proxy', takeover: 'auto', workerHook: true, chunkMB: 2 })
    expect(JSON.stringify(pub)).not.toContain(configured.token)
  })
})

describe('applyForm', () => {
  it('keeps the stored token when the field is left empty', () => {
    const result = applyForm(configured, form())
    expect(result).toEqual({ ok: true, config: { ...configured, baseUrl: 'https://nas.example' } })
  })

  it('replaces or clears the token', () => {
    expect(applyForm(configured, form({ token: ' ba_new ' }))).toMatchObject({ ok: true, config: { token: 'ba_new' } })
    expect(applyForm(configured, form({ token: 'ba_new', clearToken: true }))).toMatchObject({
      ok: true,
      config: { token: '' },
    })
  })

  it('applies the mode and switches', () => {
    const result = applyForm(DEFAULT_CONFIG, form({ mode: 'direct', takeover: 'off', workerHook: false, token: 'x', chunkMB: ' 4 ' }))
    expect(result).toEqual({
      ok: true,
      config: { baseUrl: 'https://nas.example', token: 'x', mode: 'direct', takeover: 'off', workerHook: false, chunkMB: 4 },
    })
  })

  it.each([
    [{ baseUrl: 'nas.local' }, 'NAS 服务地址'],
    [{ mode: 'cdn' }, '媒体模式'],
    [{ takeover: 'maybe' }, '接管开关'],
    [{ token: 'a b' }, 'Token'],
    [{ chunkMB: '0' }, '代拉分块'],
    [{ chunkMB: '1.5' }, '代拉分块'],
    [{ chunkMB: '' }, '代拉分块'],
    [{ chunkMB: '32' }, '代拉分块'],
  ])('rejects %o', (extra, message) => {
    const result = applyForm(configured, form(extra))
    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toContain(message)
  })
})
