// F-US-6 diagnostics: record dedicated/shared workers, service workers and WebRTC peers the
// page creates; dedicated workers are optionally built by the Worker hook.

import type { Diagnostics } from './diag'
import { absoluteUrl } from './net'
import type { WorkerFactory } from './worker'

type Ctor = new (...args: never[]) => object

function watchConstructor(name: string, onCreate: (args: unknown[]) => void, create?: WorkerFactory): void {
  const target = (window as unknown as Record<string, Ctor | undefined>)[name]
  if (typeof target !== 'function') return
  const proxy = new Proxy(target, {
    construct(ctor, args, newTarget) {
      onCreate(args)
      return create ? create(ctor, args, newTarget) : (Reflect.construct(ctor, args, newTarget) as object)
    },
  })
  Object.defineProperty(window, name, { configurable: true, writable: true, value: proxy })
}

const scriptUrl = (args: unknown[]): string => absoluteUrl(String(args[0]))

/** `createWorker` replaces dedicated worker construction (F-US-6 Worker hook). */
export function observeWorkers(diag: Diagnostics, createWorker?: WorkerFactory): void {
  watchConstructor('Worker', (args) => diag.observe('worker', scriptUrl(args)), createWorker)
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
