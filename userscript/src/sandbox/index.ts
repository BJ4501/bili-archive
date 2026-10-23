// Sandbox entry (F-US-1): owns the GM API, the config and the NAS token; injects the page hook.

import { newChannelId } from '../shared/bridge'
import { MB } from '../shared/range'
import { bvidFromLocation } from '../shared/rules'
import { isActive } from './config'
import { startHost, type Handlers } from './host'
import { injectPage } from './inject'
import { LookupCache } from './lookup'
import { MediaProxy } from './media'
import { registerMenu } from './menu'
import { NasClient } from './nas'
import { SandboxState } from './state'
import { loadConfig } from './store'
import { startUi } from './ui'

function handlers(lookups: LookupCache, media: MediaProxy): Handlers {
  return {
    lookup: async ({ bvid }) => ({ data: await lookups.get(bvid) }),
    track: async ({ id, range }) => {
      const { buf, ...data } = await media.get(id, range)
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
  const media = nas ? new MediaProxy((id, range) => nas.media(id, range), config.chunkMB * MB) : null
  const chan = newChannelId()
  startHost({
    chan,
    handlers: lookups && media ? handlers(lookups, media) : null,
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
