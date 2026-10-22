// Page-side request classification (F-US-13 rules). Requests that no handler takes over are
// passed through untouched; takeover handlers are added per rule.

import { classifyUrl } from '../shared/rules'
import type { Diagnostics } from './diag'

export function absoluteUrl(input: string | URL): string {
  try {
    return new URL(input, location.href).href
  } catch {
    return String(input)
  }
}

function requestUrl(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url
  return absoluteUrl(input)
}

export function hookFetch(diag: Diagnostics): void {
  const original = window.fetch
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const rule = classifyUrl(requestUrl(input))
    if (rule) {
      diag.count(rule, 'hit')
      diag.count(rule, 'pass')
    }
    return original.call(this, input, init)
  } as typeof window.fetch
}

const xhrRules = new WeakMap<XMLHttpRequest, string>()

export function hookXhr(diag: Diagnostics): void {
  const proto = XMLHttpRequest.prototype
  const open = proto.open
  const send = proto.send
  proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    xhrRules.set(this, absoluteUrl(args[1] as string | URL))
    return (open as (...a: unknown[]) => void).apply(this, args)
  } as typeof proto.open
  proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const url = xhrRules.get(this)
    const rule = url ? classifyUrl(url) : null
    if (rule) {
      diag.count(rule, 'hit')
      diag.count(rule, 'pass')
    }
    return send.call(this, body)
  }
}
