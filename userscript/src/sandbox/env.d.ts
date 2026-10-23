interface GmResponse {
  status: number
  statusText: string
  responseHeaders: string
  response: unknown
  responseText?: string
  finalUrl: string
}

interface GmRequestDetails {
  method: 'GET' | 'POST' | 'HEAD'
  url: string
  headers?: Record<string, string>
  data?: string
  responseType?: 'text' | 'arraybuffer'
  timeout?: number
  onload?: (response: GmResponse) => void
  onerror?: (response: Partial<GmResponse> & { error?: string }) => void
  ontimeout?: () => void
  onabort?: () => void
}

declare function GM_xmlhttpRequest(details: GmRequestDetails): { abort(): void }
declare function GM_getValue<T>(key: string, fallback?: T): T
declare function GM_setValue(key: string, value: unknown): void
declare function GM_registerMenuCommand(name: string, callback: () => void): unknown
declare const unsafeWindow: Window

declare const __PAGE_SOURCE__: string
declare const __WORKER_SOURCE__: string
declare const __VERSION__: string
