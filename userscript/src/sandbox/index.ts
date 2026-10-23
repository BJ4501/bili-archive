// Sandbox entry (F-US-1): owns the GM API, the config and the NAS token; injects the page hook.

import { newChannelId } from '../shared/bridge'
import { MB } from '../shared/range'
import { bvidFromLocation, isLandingPage, type RuleName } from '../shared/rules'
import { isBypassed, tabStore } from './bypass'
import { compatDm, compatPlayurl, compatReplyMain, compatReplyReply, compatSubtitle, compatView, type CompatReply } from './compat'
import { isActive, type Config } from './config'
import { landingBvid, markDead, type DeadSource } from './dead'
import { startHost, type Handlers } from './host'
import { injectPage } from './inject'
import { LookupCache } from './lookup'
import { MediaProxy } from './media'
import { enqueueMenu, registerMenu } from './menu'
import { NasClient } from './nas'
import { replacePageText, whenParsed } from './pagetext'
import { SandboxState } from './state'
import { gmStore, loadConfig } from './store'
import { startUi } from './ui'

interface Services {
  nas: NasClient
  lookups: LookupCache
  media: MediaProxy
}

function handlers(config: Config, state: SandboxState, { nas, lookups, media }: Services): Handlers {
  const checked = (rule: RuleName) => async (reply: Promise<CompatReply>) => {
    const value = await reply
    if (value.state === 'invalid') state.invalid(rule, value.reason)
    return { data: value }
  }
  return {
    lookup: async ({ bvid }) => ({ data: isBypassed(tabStore(), bvid) ? { state: 'missing' } : await lookups.get(bvid) }),
    playurl: (args) => checked('playurl')(compatPlayurl(nas, config, args)),
    view: (args) => checked('view')(compatView(nas, args)),
    replyMain: (args) => checked('replyMain')(compatReplyMain(nas, args)),
    replyReply: (args) => checked('replyReply')(compatReplyReply(nas, args)),
    subtitle: (args) => checked('subtitle')(compatSubtitle(nas, args)),
    dm: async (args) => {
      const reply = await compatDm(nas, args)
      if (reply.state === 'missing') return { data: reply }
      return { data: { state: 'ok', status: reply.status }, buf: reply.buf }
    },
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
  const active = isActive(config) && !isBypassed(tabStore(), bvidFromLocation(location.href))
  const nas = active ? new NasClient(config) : null
  const services: Services | null = nas && {
    nas,
    lookups: new LookupCache(nas),
    media: new MediaProxy((id, range) => nas.media(id, range), config.chunkMB * MB),
  }
  let offerEnqueue: () => void = () => undefined
  const identify = (bvid: string | null) => {
    state.bvid = bvid
    state.bypass = isActive(config) && isBypassed(tabStore(), bvid)
    state.lookup = services && bvid && !state.bypass ? { state: 'pending' } : null
    state.changed()
    if (!services || !bvid || state.bypass) return
    void services.lookups.get(bvid).then((result) => {
      if (state.bvid !== bvid) return
      state.lookup = result
      state.changed()
      if (result.state === 'missing') offerEnqueue()
      if (result.state === 'archived') whenParsed(() => state.bvid === bvid && replacePageText(document, result.data))
    })
  }
  const showDead = (bvid: string, source: DeadSource, code: number | null) => {
    if (!services || state.dead?.bvid === bvid) return
    state.dead = { bvid, source, code, lookup: { state: 'pending' } }
    state.changed()
    void services.lookups.get(bvid).then((lookup) => {
      if (state.dead?.bvid !== bvid) return
      state.dead = { ...state.dead, lookup }
      state.changed()
    })
  }
  const chan = newChannelId()
  startHost({
    chan,
    handlers: services && handlers(config, state, services),
    onEvent: (event) => {
      if (event.type === 'route') identify(event.data.bvid)
      else if (event.type === 'dead') {
        markDead(gmStore, event.data.bvid, Date.now())
        showDead(event.data.bvid, 'state', event.data.code)
      } else state.pageEvent(event)
    },
    onError: (where, error) => state.error(where, error),
  })
  try {
    state.injected = injectPage(__PAGE_SOURCE__, {
      chan,
      active,
      mode: config.mode,
      workerHook: config.workerHook,
      version: __VERSION__,
    })
  } catch (error) {
    state.injected = false
    state.error('inject', error)
  }
  if (!state.injected) state.error('inject', '页面脚本未执行（可能被 CSP 拦截）')
  identify(bvidFromLocation(location.href))
  if (isLandingPage(location.href)) {
    const found = landingBvid(gmStore, location.href, document.referrer, Date.now())
    if (found) showDead(found.bvid, found.source, null)
  }
  const ui = startUi(state, config)
  registerMenu(state, config, ui)
  if (services) {
    offerEnqueue = enqueueMenu(state, services.nas, ui)
    if (state.lookup?.state === 'missing') offerEnqueue()
  }
}

main()
