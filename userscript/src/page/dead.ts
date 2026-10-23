// F-US-11: report a server-rendered error state as soon as __INITIAL_STATE__ is assigned, i.e.
// before any client-side jump to a landing page. Late injection checks the current value.

import type { Dead } from '../shared/bridge'
import { RULES, readDeadState, readInitialState } from '../shared/rules'

export function watchDead(target: object, currentBvid: () => string | null, report: (dead: Dead) => void): void {
  const name = RULES.initVars.initialState
  const check = (state: unknown) => {
    const dead = readDeadState(state)
    const bvid = currentBvid() ?? readInitialState(state).bvid
    if (dead && bvid) report({ bvid, ...dead })
  }
  const own = Object.getOwnPropertyDescriptor(target, name)
  if (own) return check(own.get ? own.get.call(target) : own.value)
  let value: unknown
  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: true,
    get: () => value,
    set: (next: unknown) => {
      value = next
      try {
        check(next)
      } catch {
        // the page's own assignment must never fail
      }
    },
  })
}
