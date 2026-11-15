import { Agent, Dispatcher, interceptors, request } from 'undici';
import type { JsonPrimitive } from '../../shared/json.js';

export type HttpParameters = Record<string, JsonPrimitive | undefined>;
export interface HttpOptions {
  method?: Dispatcher.HttpMethod;
  params?: HttpParameters;
  form?: HttpParameters;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  redirects?: boolean;
  timeout?: number;
  readTimeout?: number;
  body?: string | Buffer;
}

export class HttpResponse {
  readonly headers: Headers;
  readonly status: number;
  readonly body: Dispatcher.ResponseData['body'];

  constructor(response: Dispatcher.ResponseData) {
    this.status = response.statusCode;
    this.body = response.body;
    this.headers = new Headers();
    for (const [key, value] of Object.entries(response.headers)) {
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value])
        this.headers.append(key, item);
    }
  }

  async buffer(): Promise<Buffer> {
    return Buffer.from(await this.body.arrayBuffer());
  }
  async text(): Promise<string> {
    return (await this.buffer()).toString('utf8');
  }
  cookies(): Record<string, string> {
    return Object.fromEntries(
      this.headers.getSetCookie().flatMap((cookie) => {
        const pair = cookie.split(';', 1)[0]!;
        const index = pair.indexOf('=');
        return index < 0 ? [] : [[pair.slice(0, index).trim(), pair.slice(index + 1).trim()]];
      }),
    );
  }
}

function parameters(input: HttpParameters): URLSearchParams {
  return new URLSearchParams(
    Object.entries(input).flatMap(([key, value]): [string, string][] =>
      value === undefined ? [] : [[key, value === null ? '' : String(value)]],
    ),
  );
}

/** API 与 CDN 共用可取消的传输，但限流和带宽策略由各自调用方管理。 */
export class HttpTransport {
  private readonly controller = new AbortController();
  private readonly direct: Dispatcher;
  private readonly redirecting: Dispatcher;

  constructor(private readonly agent: Dispatcher = new Agent({ connect: { timeout: 20_000 } })) {
    this.direct = agent.compose(interceptors.decompress());
    this.redirecting = this.direct.compose(interceptors.redirect({ maxRedirections: 20 }));
  }

  async request(url: string, options: HttpOptions = {}): Promise<HttpResponse> {
    const target = new URL(url);
    if (options.params) for (const [key, value] of parameters(options.params)) target.searchParams.set(key, value);
    const headers = { ...options.headers };
    const body = options.form ? parameters(options.form).toString() : options.body;
    if (options.form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const signal = options.signal ? AbortSignal.any([options.signal, this.controller.signal]) : this.controller.signal;
    const response = await request(target, {
      method: options.method ?? 'GET',
      headers,
      body,
      signal,
      headersTimeout: (options.timeout ?? 20) * 1000,
      bodyTimeout: (options.readTimeout ?? options.timeout ?? 20) * 1000,
      dispatcher: options.redirects ? this.redirecting : this.direct,
    });
    return new HttpResponse(response);
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.agent.close();
  }
}
