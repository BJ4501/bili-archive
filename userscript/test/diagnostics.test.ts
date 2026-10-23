import { beforeAll, describe, expect, it } from 'vitest'
import type { Config } from '../src/sandbox/config'
import { SandboxState } from '../src/sandbox/state'

const TOKEN = 'ba_very-secret-token'
const config: Config = { baseUrl: 'http://nas:8686', token: TOKEN, mode: 'proxy', takeover: 'auto', workerHook: true, chunkMB: 2 }
let buildDiagnostics: typeof import('../src/sandbox/diagnostics').buildDiagnostics

beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).__VERSION__ = '9.9.9'
  ;({ buildDiagnostics } = await import('../src/sandbox/diagnostics'))
})

function sampleState(): SandboxState {
  const state = new SandboxState({ scriptsInDom: 2, readyState: 'loading' })
  state.hide(TOKEN)
  state.injected = true
  state.bvid = 'BV1GJ411x7h7'
  state.lookup = { state: 'missing' }
  state.pageEvent({
    ns: 'bili-archive',
    chan: 'c',
    dir: 'evt',
    type: 'hello',
    data: { scriptsInDom: 3, readyState: 'loading', late: { playinfo: true, initialState: false } },
  })
  state.pageEvent({
    ns: 'bili-archive',
    chan: 'c',
    dir: 'evt',
    type: 'diag',
    data: {
      counters: { playurl: { hit: 2, pass: 2, invalid: 0 } },
      observed: { worker: ['https://www.bilibili.com/w.js'], sharedWorker: [], serviceWorker: [], rtc: 1 },
      errors: [{ t: 5, where: 'fetch', message: 'page boom' }],
    },
  })
  state.error('nas', new Error(`request with ${TOKEN} failed`))
  return state
}

describe('buildDiagnostics', () => {
  it('reports versions, injection timing, counters, observations and errors', () => {
    const report = JSON.parse(buildDiagnostics(sampleState(), config, 'https://www.bilibili.com/video/BV1GJ411x7h7/', 'UA'))
    expect(report.script.version).toBe('9.9.9')
    expect(report.script.rules).toMatch(/^\d{4}/)
    expect(report.injection).toMatchObject({
      sandboxScriptsInDom: 2,
      pageInjected: true,
      pageScriptsInDom: 3,
      lateInjection: true,
    })
    expect(report.rules.playurl).toEqual({ hit: 2, pass: 2, invalid: 0 })
    expect(report.observed.rtc).toBe(1)
    expect(report.lookup).toEqual({ state: 'missing' })
    expect(report.errors.map((e: { side: string }) => e.side)).toEqual(['page', 'sandbox'])
    expect(report.config).toMatchObject({ tokenSet: true, baseUrl: 'http://nas:8686' })
  })

  it('reports the dead video the page is about', () => {
    const state = sampleState()
    state.dead = { bvid: 'BV1GJ411x7h7', source: 'mark', code: null, lookup: { state: 'missing' } }
    const report = JSON.parse(buildDiagnostics(state, config, 'https://www.bilibili.com/404', 'UA'))
    expect(report.dead).toEqual({ bvid: 'BV1GJ411x7h7', source: 'mark', code: null, lookup: 'missing' })
  })

  it('never contains the token', () => {
    const text = buildDiagnostics(sampleState(), config, 'https://www.bilibili.com/', 'UA')
    expect(text).not.toContain(TOKEN)
    expect(text).toContain('***')
  })

  it('keeps only the last 20 errors', () => {
    const state = sampleState()
    for (let i = 0; i < 30; i++) state.error('x', `e${i}`)
    const report = JSON.parse(buildDiagnostics(state, config, 'https://www.bilibili.com/', 'UA'))
    expect(report.errors).toHaveLength(20)
    expect(report.errors.at(-1).message).toBe('e29')
  })
})
