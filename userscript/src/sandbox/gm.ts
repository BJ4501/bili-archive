export interface HttpResult {
  status: number
  headers: Record<string, string>
  body: unknown
}

export class RequestError extends Error {
  constructor(
    readonly kind: 'network' | 'timeout' | 'aborted',
    message: string,
  ) {
    super(message)
    this.name = 'RequestError'
  }
}

export function parseHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at <= 0) continue
    headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim()
  }
  return headers
}

export interface HttpRequest {
  method: 'GET' | 'POST'
  url: string
  headers: Record<string, string>
  responseType: 'text' | 'arraybuffer'
  timeoutMs: number
}

export function gmRequest(request: HttpRequest): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: request.method,
      url: request.url,
      headers: request.headers,
      responseType: request.responseType,
      timeout: request.timeoutMs,
      onload: (response) =>
        resolve({
          status: response.status,
          headers: parseHeaders(response.responseHeaders || ''),
          body: request.responseType === 'text' ? (response.responseText ?? response.response) : response.response,
        }),
      onerror: (response) => reject(new RequestError('network', response?.error || `network error ${request.method}`)),
      ontimeout: () => reject(new RequestError('timeout', `timeout after ${request.timeoutMs} ms`)),
      onabort: () => reject(new RequestError('aborted', 'aborted')),
    })
  })
}
