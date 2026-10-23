// F-US-6 Worker hook: dedicated workers start from a blob that runs the worker hook first and
// then loads the original script; their placeholder track requests come back to the page.

import { NS } from '../shared/bridge'
import { isWorkerRequest, type WorkerRequest } from '../shared/worker'
import type { Diagnostics } from './diag'
import { absoluteUrl, type Handler } from './net'

export type WorkerFactory = (ctor: new (...args: never[]) => object, args: unknown[], newTarget: unknown) => object

function blobSource(hook: string, url: string, module: boolean): string {
  const load = module ? `import ${JSON.stringify(url)};` : `importScripts(${JSON.stringify(url)});`
  return `${hook}\n;${load}\n`
}

function serve(worker: Worker, track: Handler, diag: Diagnostics, message: WorkerRequest): void {
  const reply = (data: Record<string, unknown>, transfer: Transferable[] = []) =>
    worker.postMessage({ ns: NS, dir: 'wres', id: message.id, ...data }, transfer)
  diag.count('track', 'hit')
  Promise.resolve(track({ rule: 'track', url: message.url, method: 'GET', range: message.range }))
    .then((answer) => {
      if (!answer || typeof answer.body === 'string') throw new Error('no track answer')
      reply({ ok: true, status: answer.status, headers: answer.headers, buf: answer.body }, [answer.body])
    })
    .catch((error: unknown) => {
      diag.error('worker:track', error)
      reply({ ok: false, error: error instanceof Error ? error.message : String(error) })
    })
}

export function workerFactory(hook: string, track: Handler, diag: Diagnostics): WorkerFactory {
  return (ctor, args, newTarget) => {
    const options = args[1] as WorkerOptions | undefined
    const url = absoluteUrl(String(args[0]))
    const blob = URL.createObjectURL(new Blob([blobSource(hook, url, options?.type === 'module')], { type: 'text/javascript' }))
    let worker: Worker
    try {
      worker = Reflect.construct(ctor, [blob, ...args.slice(1)], newTarget as Function) as Worker
    } catch (error) {
      diag.error('worker:blob', error)
      return Reflect.construct(ctor, args, newTarget as Function)
    } finally {
      setTimeout(() => URL.revokeObjectURL(blob), 10_000)
    }
    worker.addEventListener('message', (event) => {
      if (!isWorkerRequest(event.data)) return
      event.stopImmediatePropagation()
      serve(worker, track, diag, event.data)
    })
    return worker
  }
}
