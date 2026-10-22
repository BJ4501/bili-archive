import {
  NS,
  isResponse,
  type EventMessage,
  type Op,
  type OpArgs,
  type ResponseMessage,
} from '../shared/bridge'

export interface Channel {
  emit<T extends EventMessage['type']>(type: T, data: Extract<EventMessage, { type: T }>['data']): void
  request<O extends Op>(op: O, args: OpArgs[O], timeoutMs: number): Promise<ResponseMessage>
}

export function openChannel(chan: string): Channel {
  const post = window.postMessage.bind(window)
  const origin = location.origin
  const pending = new Map<number, (message: ResponseMessage) => void>()
  let seq = 0

  window.addEventListener('message', (event) => {
    if (event.origin !== origin || !isResponse(event.data, chan)) return
    const resolve = pending.get(event.data.id)
    if (!resolve) return
    pending.delete(event.data.id)
    event.stopImmediatePropagation()
    resolve(event.data)
  })

  return {
    emit(type, data) {
      post({ ns: NS, chan, dir: 'evt', type, data }, origin)
    },
    request(op, args, timeoutMs) {
      const id = ++seq
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          resolve({ ns: NS, chan, dir: 'res', id, ok: false, error: 'timeout' })
        }, timeoutMs)
        pending.set(id, (message) => {
          clearTimeout(timer)
          resolve(message)
        })
        post({ ns: NS, chan, dir: 'req', id, op, args }, origin)
      })
    },
  }
}
