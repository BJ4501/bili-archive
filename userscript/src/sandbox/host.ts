// Sandbox end of the bridge: validates every page message, answers whitelisted read-only ops
// and transfers ArrayBuffers instead of copying them.

import {
  NS,
  isEvent,
  isRequest,
  type EventMessage,
  type Op,
  type OpArgs,
  type ResponseMessage,
} from '../shared/bridge'

export interface Reply {
  data?: unknown
  buf?: ArrayBuffer
}

export type Handlers = { [O in Op]: (args: OpArgs[O]) => Promise<Reply> }

export interface HostOptions {
  chan: string
  handlers: Handlers | null
  onEvent: (event: EventMessage) => void
  onError: (where: string, error: unknown) => void
}

export function startHost(options: HostOptions): void {
  const { chan } = options
  const origin = location.origin
  const respond = (message: ResponseMessage) => {
    const transfer = message.buf ? [message.buf] : []
    window.postMessage(message, origin, transfer)
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== origin) return
    const data: unknown = event.data
    if (isEvent(data, chan)) {
      options.onEvent(data)
      return
    }
    if (!isRequest(data, chan)) return
    const { id, op } = data
    const handlers = options.handlers
    if (!handlers) {
      respond({ ns: NS, chan, dir: 'res', id, ok: false, error: 'inactive' })
      return
    }
    const handler = handlers[op] as (args: unknown) => Promise<Reply>
    handler(data.args).then(
      (reply) => respond({ ns: NS, chan, dir: 'res', id, ok: true, ...reply }),
      (error: unknown) => {
        options.onError(`bridge:${op}`, error)
        respond({ ns: NS, chan, dir: 'res', id, ok: false, error: error instanceof Error ? error.message : 'error' })
      },
    )
  })
}
