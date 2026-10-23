// Page-context entry (F-US-1): injected by the sandbox as an inline <script>, no GM API here.

import { readyEventName, type PageArgs } from '../shared/bridge'
import { RULES } from '../shared/rules'
import { openChannel } from './channel'
import { Diagnostics } from './diag'
import { hookFetch, hookXhr } from './net'
import { observeWorkers } from './observe'
import { trapPlayinfo } from './playinfo'
import { Identity } from './route'

const own = (name: string): boolean => Object.prototype.hasOwnProperty.call(window, name)

export function main(args: PageArgs): void {
  const channel = openChannel(args.chan)
  const diag = new Diagnostics((data) => channel.emit('diag', data))
  document.dispatchEvent(new Event(readyEventName(args.chan)))
  channel.emit('hello', {
    scriptsInDom: document.scripts.length,
    readyState: document.readyState,
    late: { playinfo: own(RULES.initVars.playinfo), initialState: own(RULES.initVars.initialState) },
  })
  if (!args.active) return
  try {
    trapPlayinfo()
  } catch (error) {
    diag.error('playinfo', error)
  }
  const identity = new Identity((bvid) => channel.emit('route', { bvid }))
  const steps: [string, () => void][] = [
    ['fetch', () => hookFetch(diag, {})],
    ['xhr', () => hookXhr(diag, {})],
    ['observe', () => observeWorkers(diag)],
    ['route', () => identity.watch()],
  ]
  for (const [where, step] of steps) {
    try {
      step()
    } catch (error) {
      diag.error(where, error)
    }
  }
}
