import pino, { type Logger } from 'pino';
import type { Dispatcher } from 'undici';
import {
  HttpTransport,
  type HttpOptions,
  type HttpParameters,
  type HttpResponse,
} from '../../infrastructure/http/transport.js';
import { Mutex } from '../../shared/async.js';
import { number, object, optionalObject, parseJson, text, type JsonObject, type JsonValue } from '../../shared/json.js';
import { epoch, systemClock, type Clock } from '../../shared/time.js';
import { CircuitBreaker, type CircuitSnapshot } from './circuit.js';
import { Credential, Fingerprint, generateUuid, ticketSign } from './credentials.js';
import { BiliApiError, NotLoggedInError, RiskControlError, TransportError } from './errors.js';
import { keyFromUrl, keysFromNav, mixinKey, signWbi, type WbiKeys } from './identity.js';
import { RateLimiter } from './rate-limit.js';
import { EndpointStats } from './stats.js';

export const API = 'https://api.bilibili.com';
export const PASSPORT = 'https://passport.bilibili.com';
export const WWW = 'https://www.bilibili.com';
export const REFERER = `${WWW}/`;
export const DEFAULT_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const SPI = `${API}/x/frontend/finger/spi`;
const TICKET = `${API}/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket`;
const NAV = `${API}/x/web-interface/nav`;

/** API 请求选项；check=false 仅跳过业务 code 校验，HTTP 错误和风控仍会抛出。 */
export interface BiliOptions {
  params?: HttpParameters;
  data?: HttpParameters;
  headers?: Record<string, string>;
  priority?: number;
  endpoint?: string;
  signed?: boolean;
  check?: boolean;
  signal?: AbortSignal;
}

/** 指标按主机和路径聚合，去除查询参数中的临时签名，也避免高基数标签。 */
export function endpointOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.host}${parsed.pathname}`;
}

/** 同时保留原始字节和可选 JSON，二进制接口没有 payload 不代表请求失败。 */
export class BiliResponse {
  constructor(
    readonly http: HttpResponse,
    readonly content: Buffer,
    readonly payload: JsonObject | null,
  ) {}

  get code(): number | null {
    return this.payload?.code === null || this.payload?.code === undefined ? null : number(this.payload.code);
  }

  get data(): JsonValue {
    return this.payload?.data ?? null;
  }
}

/** 业务错误与传输错误分开；-101 转为登录错误，让 Worker 延期而非消耗重试预算。 */
export function raiseForCode(endpoint: string, response: BiliResponse): void {
  const code = response.code;
  if (code === 0 || code === null) return;

  const message = text(response.payload?.message);
  if (code === -101) throw new NotLoggedInError(endpoint, code, message);
  throw new BiliApiError(endpoint, code, message);
}

/** 集中处理 API 限流、风控、设备指纹和签名；CDN 不占用 API 配额。 */
export class BiliClient {
  readonly limiter: RateLimiter;
  readonly breaker: CircuitBreaker;
  readonly stats: EndpointStats;
  readonly clock: Clock;
  readonly logger: Logger;
  ua = DEFAULT_UA;
  fingerprint = new Fingerprint();
  credential: Credential | null = null;
  wbiKeys: WbiKeys | null = null;
  onFingerprintChange?: (fingerprint: Fingerprint) => void | Promise<void>;
  onCircuitChange?: (snapshot: CircuitSnapshot) => void | Promise<void>;
  private readonly readyLock = new Mutex();
  private readonly wbiLock = new Mutex();
  private readonly controller = new AbortController();
  private readonly transport: HttpTransport;
  private readonly dayFormatter: Intl.DateTimeFormat;
  private ticketRetryAt = 0;

  constructor(
    private readonly options: {
      rate?: number;
      quotas?: Record<number, number>;
      breaker?: CircuitBreaker;
      tz?: string;
      transport?: HttpTransport;
      dispatcher?: Dispatcher;
      timeout?: number;
      clock?: Clock;
      logger?: Logger;
    } = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.logger = options.logger ?? pino({ enabled: false });
    this.transport = options.transport ?? new HttpTransport(options.dispatcher);
    this.limiter = new RateLimiter(options.rate ?? 0.5, { quotas: options.quotas, now: () => this.clock.monotonic() });
    this.breaker = options.breaker ?? new CircuitBreaker({ now: () => this.now() });
    this.stats = new EndpointStats(() => this.now());
    this.dayFormatter = new Intl.DateTimeFormat('en', {
      timeZone: options.tz ?? 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  now(): number {
    return epoch(this.clock.now());
  }

  today(): string {
    const parts = Object.fromEntries(
      this.dayFormatter.formatToParts(new Date(this.clock.now())).map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  /** 切换账号使用的 UA、设备指纹和凭证，并解除旧账号留下的票据刷新冷却。 */
  use(ua: string, fingerprint: Fingerprint, credential: Credential | null): void {
    this.ua = ua;
    this.fingerprint = fingerprint;
    this.credential = credential;
    this.ticketRetryAt = 0;
  }

  cookieHeader(): string {
    return Object.entries({ ...this.fingerprint.cookies(), ...this.credential?.cookies })
      .map(([key, value]) => `${key}=${value}`)
      .join('; ');
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.transport.close();
  }

  private signal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
  }

  /** CDN 不占 API 配额，也不自动附带登录 Cookie；限速和分段重试由下载层负责。 */
  async cdn(url: string, options: HttpOptions = {}): Promise<HttpResponse> {
    return this.transport.request(url, {
      ...options,
      redirects: true,
      readTimeout: options.readTimeout ?? 60,
      signal: this.signal(options.signal),
      headers: { 'User-Agent': this.ua, Referer: REFERER, ...options.headers },
    });
  }

  /** 底层 API 请求不触发指纹准备或 WBI 签名，供初始化链调用，避免递归准备。 */
  async send(method: Dispatcher.HttpMethod, url: string, options: BiliOptions = {}): Promise<BiliResponse> {
    const endpoint = options.endpoint ?? endpointOf(url);
    const signal = this.signal(options.signal);
    this.breaker.raiseIfPaused();
    await this.limiter.acquire(options.priority ?? 3, signal);
    // 等待限流时可能发生风控，出队后须重新检查并领取半开探测名额。
    const probe = this.breaker.check();

    const headers: Record<string, string> = { 'User-Agent': this.ua, Referer: REFERER };
    if (method !== 'GET') headers.Origin = WWW;
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    let http: HttpResponse, content: Buffer;
    try {
      http = await this.transport.request(url, {
        method,
        params: options.params,
        form: options.data,
        headers: { ...headers, ...options.headers },
        timeout: this.options.timeout,
        signal,
      });
      content = await http.buffer();
    } catch (error) {
      this.breaker.release(probe);
      if (signal.aborted) throw error;

      this.stats.record(endpoint, 'http_error');
      // 底层错误消息可能带完整签名 URL，只保留错误种类和无查询参数的接口名。
      throw new TransportError(`${endpoint}: ${error instanceof Error ? error.name : 'request failed'}`);
    }

    let payload: JsonObject | null = null;
    if (http.headers.get('content-type')?.includes('json')) {
      try {
        const value = parseJson(content.toString('utf8'));
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) payload = value;
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
      }
    }

    const response = new BiliResponse(http, content, payload);
    const voucher =
      payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data) ? payload.data.v_voucher : null;
    const risk =
      http.status === 412
        ? 'http 412'
        : [-412, -352].includes(response.code ?? 0)
          ? `code ${response.code}`
          : voucher
            ? 'captcha'
            : null;
    if (risk) {
      this.stats.record(endpoint, 'risk', response.code);
      if (this.breaker.trip(risk)) {
        this.logger.warn({ endpoint, reason: risk }, 'circuit opened');
        await this.onCircuitChange?.(this.breaker.snapshot());
      }
      throw new RiskControlError(endpoint, risk);
    }

    if (http.status >= 400) {
      this.breaker.release(probe);
      this.stats.record(endpoint, 'http_error', http.status);
      throw new TransportError(`${endpoint}: HTTP ${http.status}`);
    }

    // 业务拒绝仍说明接口可达，可用于半开探测恢复；登录失效由业务码另行处理。
    this.stats.record(endpoint, response.code === 0 || response.code === null ? 'ok' : 'api_error', response.code);
    if (this.breaker.recordSuccess(probe)) {
      this.logger.info('circuit closed after successful probes');
      await this.onCircuitChange?.(this.breaker.snapshot());
    }
    return response;
  }

  /** 准备指纹后签名并发送；签名请求遇 -403 只刷新密钥重试一次，不无限重签。 */
  async call(method: Dispatcher.HttpMethod, url: string, options: BiliOptions = {}): Promise<BiliResponse> {
    await this.ensureReady(options.priority ?? 3, options.signal);
    const once = async () => {
      let params = options.params;
      if (options.signed) {
        const keys = await this.refreshWbiKeys(options.priority ?? 3, false, options.signal);
        params = signWbi(params ?? {}, mixinKey(keys.img_key, keys.sub_key), Math.floor(this.now()));
      }
      return this.send(method, url, { ...options, params });
    };

    let response = await once();
    if (options.signed && response.code === -403) {
      await this.refreshWbiKeys(options.priority ?? 3, true, options.signal);
      response = await once();
    }

    if (options.check !== false) raiseForCode(options.endpoint ?? endpointOf(url), response);
    return response;
  }

  async get(url: string, options: BiliOptions = {}): Promise<JsonValue> {
    return (await this.call('GET', url, options)).data;
  }

  async post(url: string, options: BiliOptions = {}): Promise<JsonValue> {
    return (await this.call('POST', url, options)).data;
  }

  private ticketDue(): boolean {
    return this.now() >= this.ticketRetryAt && this.fingerprint.ticketDue(this.now());
  }

  /** 并发请求共用准备锁，锁内再次检查状态，避免重复创建指纹或刷新票据。 */
  async ensureReady(priority = 0, signal?: AbortSignal): Promise<void> {
    if (this.fingerprint.activated && !this.ticketDue()) return;

    await this.readyLock.run(async () => {
      if (!this.fingerprint.activated) {
        const response = await this.send('GET', SPI, { priority, signal });
        raiseForCode(endpointOf(SPI), response);
        const data = optionalObject(response.data);
        if (!data.b_3 || !data.b_4) throw new BiliApiError(endpointOf(SPI), -1, 'spi returned no buvid');

        this.fingerprint = new Fingerprint({
          buvid3: data.b_3,
          buvid4: data.b_4,
          b_nut: response.http.cookies().b_nut ?? String(Math.floor(this.now())),
          uuid: generateUuid(Math.floor(this.now() * 1000)),
        });
        await this.onFingerprintChange?.(this.fingerprint);
      }
      if (this.ticketDue()) await this.refreshTicket(priority, signal);
    });
  }

  private async refreshTicket(priority: number, signal?: AbortSignal): Promise<void> {
    const timestamp = Math.floor(this.now());
    let data: JsonObject;
    try {
      const response = await this.send('POST', TICKET, {
        priority,
        signal,
        params: {
          key_id: 'ec02',
          hexsign: ticketSign(timestamp),
          'context[ts]': timestamp,
          csrf: this.credential?.csrf ?? '',
        },
      });
      raiseForCode(endpointOf(TICKET), response);
      data = object(response.data);
      if (typeof data.ticket !== 'string' || data.created_at === undefined || data.ttl === undefined)
        throw new TypeError('invalid ticket response');
      this.fingerprint = this.fingerprint.withTicket(data.ticket, number(data.created_at) + number(data.ttl));
    } catch (error) {
      // 票据的可预期失败不阻断已有指纹，十分钟后再试；风控和熔断异常不能在此吞掉。
      if (!(
        error instanceof BiliApiError ||
        error instanceof TransportError ||
        error instanceof TypeError ||
        error instanceof RangeError
      ))
        throw error;
      this.ticketRetryAt = this.now() + 600;
      this.logger.warn({ err: error }, 'bili_ticket refresh failed');
      return;
    }

    const nav = optionalObject(data.nav);
    if (nav.img && nav.sub)
      this.wbiKeys = { img_key: keyFromUrl(text(nav.img)), sub_key: keyFromUrl(text(nav.sub)), day: this.today() };
    await this.onFingerprintChange?.(this.fingerprint);
  }

  /** 未登录的 nav 响应仍可能包含 WBI 密钥，因此允许 -101 并返回访客状态。 */
  async nav(priority = 0, signal?: AbortSignal): Promise<JsonObject> {
    await this.ensureReady(priority, signal);
    const response = await this.send('GET', NAV, { priority, signal });
    if (response.code !== 0 && response.code !== -101) raiseForCode(endpointOf(NAV), response);
    const data = optionalObject(response.data);
    if (data.wbi_img && Object.keys(object(data.wbi_img)).length) this.wbiKeys = keysFromNav(data, this.today());
    return data;
  }

  /** 密钥按配置时区的日期缓存，跨日或显式 force 才刷新，不按固定 24 小时失效。 */
  async refreshWbiKeys(priority = 0, force = false, signal?: AbortSignal): Promise<WbiKeys> {
    return this.wbiLock.run(async () => {
      if (force || !this.wbiKeys || this.wbiKeys.day !== this.today()) await this.nav(priority, signal);
      if (!this.wbiKeys) throw new BiliApiError(endpointOf(NAV), -1, 'nav returned no wbi keys');
      return this.wbiKeys;
    });
  }
}
