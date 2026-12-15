/** 请求失败信息；status 为 HTTP 状态码，0 表示未收到响应的网络故障。 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type UnauthorizedHandler = (expired: boolean) => void;
let authenticated = false;
const sessionKey = 'bili-archive.signed-in';
try {
  authenticated = sessionStorage.getItem(sessionKey) === '1';
} catch {
  /* 仅在当前页面记录登录状态 */
}
export function markAuthenticated(active: boolean) {
  if (active === authenticated) return;
  authenticated = active;
  try {
    if (active) sessionStorage.setItem(sessionKey, '1');
    else sessionStorage.removeItem(sessionKey);
  } catch {
    /* 浏览器禁用存储时保留内存状态 */
  }
}
type Query = Record<string, string | number | boolean | null | undefined>;

/** 同源 JSON 请求选项；认证失败默认交由全局处理器跳转。 */
export interface RequestOptions {
  method?: string;
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  /** 登录等需要自行处理 401 的请求应设为 false。 */
  redirectOn401?: boolean;
}

let onUnauthorized: UnauthorizedHandler = () => {};

/** 由应用入口注入跳转行为，避免请求层依赖路由模块。 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler): void {
  onUnauthorized = handler;
}

/** 省略空筛选值，同时保留有意义的 0 和 false。 */
export function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== null && value !== undefined && value !== '') params.append(key, String(value));
  }

  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/** 兼容 detail 文本和校验错误列表；无可读内容时显示 HTTP 状态码。 */
export function errorMessage(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail) return detail;

  if (Array.isArray(detail)) {
    const messages = detail.map((d) => (d as { msg?: unknown })?.msg).filter((m) => typeof m === 'string');
    if (messages.length) return messages.join('; ');
  }

  return `HTTP ${status}`;
}

async function parseBody(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  if (response.status === 204) return null;
  if (type.includes('json')) return response.json().catch(() => null);
  return response.text();
}

/** 发起同源请求并统一处理网络故障和 HTTP 错误；成功时返回未读取的响应。 */
async function send(path: string, options: RequestOptions, accept: string): Promise<Response> {
  const headers: Record<string, string> = { Accept: accept };
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
    credentials: 'same-origin',
    signal: options.signal,
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, '无法连接服务器');
  }

  if (!response.ok) {
    if (response.status === 401 && options.redirectOn401 !== false) {
      onUnauthorized(authenticated);
      markAuthenticated(false);
    }
    throw new ApiError(response.status, errorMessage(response.status, await parseBody(response)));
  }

  if (options.redirectOn401 !== false) markAuthenticated(true);
  return response;
}

/**
 * 携带同源会话请求 API；HTTP 和网络故障抛出 ApiError，取消异常保持原样。
 * 204 返回 null；泛型仅描述响应类型，不执行运行时校验。
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return (await parseBody(await send(path, options, 'application/json'))) as T;
}

/** 下载类接口返回原始字节；失败时仍按 JSON 错误体解析提示。 */
export async function requestBlob(path: string, options: RequestOptions = {}): Promise<Blob> {
  return (await send(path, options, '*/*')).blob();
}

/** 各 HTTP 方法共用 request 的会话、错误处理和响应解析约定。 */
export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>(path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', body }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PUT', body }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};
