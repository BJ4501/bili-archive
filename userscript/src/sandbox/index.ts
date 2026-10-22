// Sandbox entry (F-US-1): owns the GM API, the config and the NAS token; injects the page hook.

import { newChannelId } from '../shared/bridge'
import { bvidFromLocation } from '../shared/rules'
import { isActive } from './config'
import { startHost, type Handlers } from './host'
import { injectPage } from './inject'
import { LookupCache } from './lookup'
import { registerMenu } from './menu'
import { NasClient } from './nas'
import { SandboxState } from './state'
import { loadConfig } from './store'
import { startUi } from './ui'

function handlers(nas: NasClient, lookups: LookupCache): Handlers {
  return {
    lookup: async ({ bvid }) => ({ data: await lookups.get(bvid) }),
    track: async ({ id, range }) => {
      const { buf, ...data } = await nas.media(id, range)
      return { data, buf }
    },
  }
}

function main(): void {
  const state = new SandboxState({
    scriptsInDom: document.scripts ? document.scripts.length : -1,
    readyState: document.readyState,
  })
  const config = loadConfig()
  state.hide(config.token)
  const active = isActive(config)
  const nas = active ? new NasClient(config) : null
  const lookups = nas ? new LookupCache(nas) : null
  const chan = newChannelId()
  startHost({
    chan,
    handlers: nas && lookups ? handlers(nas, lookups) : null,
    onEvent: (event) => state.pageEvent(event),
    onError: (where, error) => state.error(where, error),
  })
  try {
    state.injected = injectPage(__PAGE_SOURCE__, { chan, active, workerHook: config.workerHook, version: __VERSION__ })
  } catch (error) {
    state.injected = false
    state.error('inject', error)
  }
  if (!state.injected) state.error('inject', '页面脚本未执行（可能被 CSP 拦截）')
  state.bvid = bvidFromLocation(location.href)
  if (lookups && state.bvid) {
    state.lookup = { state: 'pending' }
    void lookups.get(state.bvid).then((result) => {
      state.lookup = result
      state.changed()
    })
  }
  const ui = startUi(state, config)
  registerMenu(state, config, ui)
}

main()
