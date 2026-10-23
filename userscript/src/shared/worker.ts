// F-US-6: messages between a hooked dedicated worker and the page that created it. The page
// owns the bridge to the sandbox; the worker only asks for placeholder track bytes.

import { NS } from './bridge'

export interface WorkerRequest {
  ns: typeof NS
  dir: 'wreq'
  id: number
  url: string
  range: string | null
}

export interface WorkerResponse {
  ns: typeof NS
  dir: 'wres'
  id: number
  ok: boolean
  status?: number
  headers?: Record<string, string>
  buf?: ArrayBuffer
  error?: string
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function isWorkerRequest(value: unknown): value is WorkerRequest {
  return (
    isObject(value) &&
    value.ns === NS &&
    value.dir === 'wreq' &&
    typeof value.id === 'number' &&
    typeof value.url === 'string' &&
    (value.range === null || typeof value.range === 'string')
  )
}

export function isWorkerResponse(value: unknown): value is WorkerResponse {
  return isObject(value) && value.ns === NS && value.dir === 'wres' && typeof value.id === 'number' && typeof value.ok === 'boolean'
}
