// F-US-1 / F-US-6: diagnostics the user copies by hand. Never sent to the NAS, never holds the token.

import { RULES } from '../shared/rules'
import { publicConfig, type Config } from './config'
import type { SandboxState } from './state'

export function buildDiagnostics(state: SandboxState, config: Config, href: string, userAgent: string): string {
  const page = state.pageDiag
  const report = {
    script: { version: __VERSION__, rules: RULES.version },
    generatedAt: new Date().toISOString(),
    url: href,
    userAgent,
    config: publicConfig(config),
    injection: {
      sandboxScriptsInDom: state.start.scriptsInDom,
      sandboxReadyState: state.start.readyState,
      pageInjected: state.injected,
      pageScriptsInDom: state.hello?.scriptsInDom ?? null,
      pageReadyState: state.hello?.readyState ?? null,
      lateInjection: state.late(),
      lateVars: state.hello?.late ?? null,
    },
    bvid: state.bvid,
    bypass: state.bypass,
    lookup: state.lookup ? { state: state.lookup.state, ...(state.lookup.state === 'error' ? { message: state.lookup.message } : {}) } : null,
    play: state.play,
    dead: state.dead && { bvid: state.dead.bvid, source: state.dead.source, code: state.dead.code, lookup: state.dead.lookup.state },
    invalid: [...state.invalidRules],
    rules: page?.counters ?? {},
    observed: page?.observed ?? null,
    errors: [...(page?.errors ?? []).map((e) => ({ ...e, side: 'page' })), ...state.errors.map((e) => ({ ...e, side: 'sandbox' }))]
      .sort((a, b) => a.t - b.t)
      .slice(-20),
  }
  return state.redact(JSON.stringify(report, null, 2))
}
