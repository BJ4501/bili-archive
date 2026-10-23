// F-US-6: runs first inside a hooked dedicated worker (blob wrapper, see page/worker.ts).
// Placeholder track requests from the worker are answered by the page through postMessage.

import { NS } from '../shared/bridge'
import { isWorkerResponse, type WorkerResponse } from '../shared/worker'
import { hookFetch, hookXhr, type Counter, type Handler } from '../page/net'

interface WorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  postMessage(message: unknown): void
}

const scope = self as unknown as WorkerScope
const pending = new Map<number, (message: WorkerResponse) => void>()
let seq = 0

scope.addEventListener('message', (event) => {
  if (!isWorkerResponse(event.data)) return
  event.stopImmediatePropagation()
  const resolve = pending.get(event.data.id)
  pending.delete(event.data.id)
  resolve?.(event.data)
})

const track: Handler = (request) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, (message) => {
      if (!message.ok || !message.buf || message.status === undefined) {
        reject(new Error(message.error ?? 'track failed'))
        return
      }
      resolve({ status: message.status, headers: message.headers ?? {}, body: message.buf })
    })
    scope.postMessage({ ns: NS, dir: 'wreq', id, url: request.url, range: request.range })
  })

const counter: Counter = { count: () => undefined, error: () => undefined }
hookFetch(counter, { track })
hookXhr(counter, { track })
