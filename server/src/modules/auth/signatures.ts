import { createHash, createHmac, randomBytes } from 'node:crypto';
import { deriveKey } from '../../infrastructure/crypto/credentials.js';
import { constantEqual } from './password.js';

export const SESSION_COOKIE = 'ba_session';
export const SESSION_TTL = 7 * 86400;
export const SIGNED_URL_TTL = 21600;
export const SCOPES = ['us:read', 'us:enqueue'] as const;
export type Scope = (typeof SCOPES)[number];

/** Token 使用高熵随机值，数据库仅保存 SHA-256 摘要供等值查询。 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newToken(): string {
  return `ba_${randomBytes(32).toString('base64url')}`;
}

/** 会话签名绑定当前密码哈希；哈希变化后旧会话失效，不依赖会话表。 */
export class SessionSigner {
  readonly #key: Buffer;

  constructor(
    secret: string,
    private readonly passwordHash: string,
  ) {
    this.#key = deriveKey(secret, 'admin-session');
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.#key).update(`${payload}|${this.passwordHash}`).digest('base64url');
  }

  issue(now = Date.now() / 1000): string {
    const payload = `${Math.floor(now + SESSION_TTL)}.${randomBytes(8).toString('base64url')}`;
    return `${payload}.${this.sign(payload)}`;
  }

  validate(token: string | null | undefined, now = Date.now() / 1000): boolean {
    if (!token || !this.passwordHash) return false;

    const split = token.lastIndexOf('.');
    if (split < 0) return false;

    const payload = token.slice(0, split),
      signature = token.slice(split + 1);
    const expires = payload.split('.')[0]!;
    return /^\d+$/.test(expires) && Number(expires) >= now && constantEqual(this.sign(payload), signature);
  }
}

/** 媒体签名绑定路径、到期秒数和 Token ID，不替代数据库中的撤销及权限检查。 */
export class UrlSigner {
  readonly #key: Buffer;

  constructor(secret: string) {
    this.#key = deriveKey(secret, 'media-url');
  }

  sign(path: string, expires: number, tokenId: number | bigint): string {
    return createHmac('sha256', this.#key).update(`${path}|${expires}|${tokenId}`).digest('base64url');
  }

  query(path: string, tokenId: number | bigint, now = Date.now() / 1000, ttl = SIGNED_URL_TTL): string {
    const expires = Math.floor(now + ttl);
    return `exp=${expires}&tid=${tokenId}&sig=${this.sign(path, expires, tokenId)}`;
  }

  url(base: string, path: string, tokenId: number | bigint, now = Date.now() / 1000): string {
    return `${base}${path}?${this.query(path, tokenId, now)}`;
  }

  /** 只验证签名和有效期，调用方仍须确认 Token 当前有效且有媒体读取权限。 */
  verify(path: string, expires: number, tokenId: number | bigint, signature: string, now = Date.now() / 1000): boolean {
    return (
      Number.isSafeInteger(expires) && expires >= now && constantEqual(this.sign(path, expires, tokenId), signature)
    );
  }
}
