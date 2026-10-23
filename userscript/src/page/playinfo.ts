// F-US-4: keep window.__playinfo__ empty so the player requests playurl, and stash the
// original value. If the inline script already ran (late injection), stash the current value.

import { RULES } from '../shared/rules'

export class PlayinfoStash {
  private value: unknown = undefined
  private used = false

  constructor(readonly late: boolean) {}

  set(value: unknown): void {
    this.value = value
    this.used = false
  }

  /** The original value, handed out once. */
  take(): unknown {
    if (this.used || this.value === undefined) return undefined
    this.used = true
    return this.value
  }
}

export function trapPlayinfo(): PlayinfoStash {
  const name = RULES.initVars.playinfo
  const own = Object.getOwnPropertyDescriptor(window, name)
  const stash = new PlayinfoStash(!!own)
  if (own) stash.set(own.get ? own.get.call(window) : own.value)
  Object.defineProperty(window, name, {
    configurable: true,
    enumerable: own?.enumerable ?? true,
    get: () => undefined,
    set: (value: unknown) => stash.set(value),
  })
  return stash
}
