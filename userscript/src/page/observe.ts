// F-US-6 diagnostics: record dedicated/shared workers, service workers and WebRTC peers the
// page creates, without changing their behaviour.

import type { Diagnostics } from './diag'
import { absoluteUrl } from './net'

type Ctor = new (...args: never[]) => object

function watchConstructor(name: string, onCreate: (args: unknown[]) => void): void {
  const target = (window as unknown as Record<string, Ctor | undefined>)[name]
  if (typeof target !== 'function') return
  const proxy = new Proxy(target, {
    construct(ctor, args, newTarget) {
      onCreate(args)
      return Reflect.construct(ctor, args, newTarget) as object
    },
  })
  Object.defineProperty(window, name, { configurable: true, writable: true, value: proxy })
}

const scriptUrl = (args: unknown[]): string => absoluteUrl(String(args[0]))

export function observeWorkers(diag: Diagnostics): void {
  watchConstructor('Worker', (args) => diag.observe('worker', scriptUrl(args)))
  watchConstructor('SharedWorker', (args) => diag.observe('sharedWorker', scriptUrl(args)))
  watchConstructor('RTCPeerConnection', () => diag.observeRtc())
  const container = navigator.serviceWorker
  if (container) {
    const register = container.register.bind(container)
    container.register = (url, options) => {
      diag.observe('serviceWorker', absoluteUrl(url))
      return register(url, options)
    }
  }
}
