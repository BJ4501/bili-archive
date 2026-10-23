// F-US-12 "本页使用 B 站源": bvids whose takeover is switched off for this tab (sessionStorage).

import { isBvid } from '../shared/rules'

export const BYPASS_KEY = 'bili-archive:bili-source'

type Store = Pick<Storage, 'getItem' | 'setItem'>

function read(store: Store): string[] {
  try {
    const value: unknown = JSON.parse(store.getItem(BYPASS_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter(isBvid) : []
  } catch {
    return []
  }
}

export function isBypassed(store: Store, bvid: string | null): boolean {
  return !!bvid && read(store).includes(bvid)
}

export function setBypassed(store: Store, bvid: string, on: boolean): void {
  const rest = read(store).filter((b) => b !== bvid)
  store.setItem(BYPASS_KEY, JSON.stringify(on ? [...rest, bvid] : rest))
}

/** sessionStorage, or a store that keeps nothing where it is unavailable. */
export function tabStore(): Store {
  try {
    const store = window.sessionStorage
    store.getItem(BYPASS_KEY)
    return store
  } catch {
    return { getItem: () => null, setItem: () => undefined }
  }
}
