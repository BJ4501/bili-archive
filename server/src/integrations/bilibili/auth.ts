import { constants, publicEncrypt } from 'node:crypto';
import { integer, number, object, optionalObject, text } from '../../shared/json.js';
import { PASSPORT, WWW, endpointOf, raiseForCode, type BiliClient } from './client.js';
import { Credential, cookiesFromUrl, filterAuthCookies } from './credentials.js';
import { BiliApiError, BiliError } from './errors.js';

export const QR_TTL_SECONDS = 180;
export type QrState = 'waiting' | 'scanned' | 'expired' | 'success';

/** 扫码入口票据，key 仅用于轮询，url 由客户端生成二维码展示。 */
export interface QrTicket {
  key: string;
  url: string;
}

/** scanned 尚未完成登录，只有 success 且取得必需 Cookie 时才携带凭证。 */
export interface QrResult {
  state: QrState;
  message: string;
  credential: Credential | null;
}

export class RefreshError extends Error {}
const QR_GENERATE = `${PASSPORT}/x/passport-login/web/qrcode/generate`;
const QR_POLL = `${PASSPORT}/x/passport-login/web/qrcode/poll`;
const COOKIE_INFO = `${PASSPORT}/x/passport-login/web/cookie/info`;
const COOKIE_REFRESH = `${PASSPORT}/x/passport-login/web/cookie/refresh`;
const CONFIRM_REFRESH = `${PASSPORT}/x/passport-login/web/confirm/refresh`;
const CORRESPOND_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----`;

/** 申请二维码，不因已有账号凭证而省略远端申请；响应缺少票据字段时按业务错误处理。 */
export async function qrGenerate(client: BiliClient): Promise<QrTicket> {
  const data = object(await client.get(QR_GENERATE, { priority: 0 }));
  if (typeof data.qrcode_key !== 'string' || typeof data.url !== 'string')
    throw new BiliApiError(endpointOf(QR_GENERATE), -1, 'invalid qrcode response');
  return { key: data.qrcode_key, url: data.url };
}

/** 外层 code 校验接口错误，data.code 才是等待、已扫描或过期等扫码状态。 */
export async function qrPoll(client: BiliClient, key: string): Promise<QrResult> {
  const response = await client.call('GET', QR_POLL, { params: { qrcode_key: key }, priority: 0 });
  const data = optionalObject(response.data),
    code = number(data.code, -1);
  const state = ({ 0: 'success', 86101: 'waiting', 86090: 'scanned', 86038: 'expired' } as Record<number, QrState>)[
    code
  ];
  if (!state) throw new BiliApiError(endpointOf(QR_POLL), code, text(data.message));
  if (state !== 'success') return { state, message: text(data.message), credential: null };

  // Set-Cookie 覆盖回跳 URL 的同名值，成功状态也必须同时取得会话和 CSRF Cookie。
  const cookies = { ...cookiesFromUrl(text(data.url)), ...filterAuthCookies(response.http.cookies()) };
  if (!cookies.SESSDATA || !cookies.bili_jct)
    throw new BiliApiError(endpointOf(QR_POLL), 0, 'login succeeded without session cookies');
  return {
    state,
    message: '',
    credential: new Credential(cookies, data.refresh_token ? text(data.refresh_token) : null),
  };
}

/** nav 的访客响应转为未登录状态，不把缺失用户资料当作有效登录。 */
export async function loginInfo(client: BiliClient, signal?: AbortSignal) {
  const data = await client.nav(0, signal);
  const isLogin = Boolean(data.isLogin);
  return {
    is_login: isLogin,
    mid: isLogin && data.mid ? integer(data.mid) : null,
    uname: isLogin ? text(data.uname) : '',
    vip: isLogin ? number(data.vipStatus) : 0,
  };
}

/** 刷新时间戳使用毫秒，远端未给有效值时采用客户端当前时间。 */
export async function cookieInfo(
  client: BiliClient,
  signal?: AbortSignal,
): Promise<{ refresh: boolean; timestamp: number }> {
  const data = object(
    await client.get(COOKIE_INFO, { params: { csrf: client.credential?.csrf ?? '' }, priority: 0, signal }),
  );
  return { refresh: Boolean(data.refresh), timestamp: number(data.timestamp) || Math.floor(client.now() * 1000) };
}

/** 按 correspond 协议对毫秒时间戳做 RSA-OAEP/SHA-256 加密，结果作为路径片段。 */
export function correspondPath(timestamp: number, key = CORRESPOND_KEY): string {
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(`refresh_${timestamp}`),
  ).toString('hex');
}

/** 只识别刷新页约定的 1-name 容器，页面结构变化时明确报错，不猜测其他文本。 */
export function parseRefreshCsrf(html: string): string {
  const match = /<div\s+id="1-name"\s*>\s*([^<\s]+)\s*<\/div>/.exec(html);
  if (!match) throw new RefreshError('refresh_csrf not found in correspond page');
  return match[1]!;
}

/** 返回新凭证交给账号服务加密保存；缺少刷新令牌或新会话字段时抛 RefreshError。 */
export async function refreshCookie(
  client: BiliClient,
  credential: Credential,
  signal?: AbortSignal,
): Promise<Credential> {
  if (!credential.refreshToken) throw new RefreshError('no refresh_token; automatic refresh disabled');

  const { timestamp } = await cookieInfo(client, signal);
  await client.ensureReady(0, signal);
  const correspond = await client.send('GET', `${WWW}/correspond/1/${correspondPath(timestamp)}`, {
    priority: 0,
    endpoint: 'www.bilibili.com/correspond/1',
    signal,
  });
  const csrf = parseRefreshCsrf(correspond.content.toString('utf8'));

  const response = await client.call('POST', COOKIE_REFRESH, {
    priority: 0,
    check: false,
    signal,
    data: { csrf: credential.csrf, refresh_csrf: csrf, source: 'main_web', refresh_token: credential.refreshToken },
  });
  try {
    raiseForCode(endpointOf(COOKIE_REFRESH), response);
  } catch (error) {
    if (error instanceof BiliApiError) throw new RefreshError(`cookie refresh rejected: code ${error.code}`);
    throw error;
  }

  const token = optionalObject(response.data).refresh_token,
    cookies = filterAuthCookies(response.http.cookies());
  if (!token || !cookies.SESSDATA || !cookies.bili_jct)
    throw new RefreshError('cookie refresh returned no new session');

  const refreshed = new Credential({ ...credential.cookies, ...cookies }, text(token));
  client.credential = refreshed;
  try {
    await client.post(CONFIRM_REFRESH, {
      priority: 0,
      signal,
      data: { csrf: refreshed.csrf, refresh_token: credential.refreshToken },
    });
  } catch (error) {
    // 远端已签发新凭证；确认旧凭证失效时取消，也必须把新凭证交回账号服务持久化。
    if (!(error instanceof BiliError || (error instanceof Error && error.name === 'AbortError'))) throw error;
    client.logger.warn({ err: error }, 'confirm refresh failed (new session kept)');
  }

  return refreshed;
}
