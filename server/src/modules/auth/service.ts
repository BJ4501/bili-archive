import type { Settings } from '../../config/settings.js';
import { DomainError } from '../../shared/errors.js';
import { apiTime, epoch, systemClock, type Clock } from '../../shared/time.js';
import type { SettingsService } from '../settings/service.js';
import type { AuthRepository, Token } from './repository.js';
import { checkPassword, hashPassword } from './password.js';
import { hashToken, newToken, SCOPES, SessionSigner, UrlSigner, type Scope } from './signatures.js';

/** 保留环境密码优先和旧哈希校验；没有可用密码时拒绝启动，不生成或输出明文。 */
export class AuthService {
  private passwordHash = '';
  private sessions: SessionSigner | null = null;
  readonly signer: UrlSigner;

  constructor(
    private readonly repository: AuthRepository,
    private readonly settings: Settings,
    private readonly values: SettingsService,
    private readonly clock: Clock = systemClock,
  ) {
    this.signer = new UrlSigner(settings.app_secret_key);
  }

  async initialize(): Promise<void> {
    if (this.settings.admin_password) this.passwordHash = await hashPassword(this.settings.admin_password);
    else {
      const stored = this.values.value('admin.password_hash');
      if (typeof stored !== 'string' || !stored)
        throw new Error('ADMIN_PASSWORD is required when no administrator password hash is stored');
      this.passwordHash = stored;
    }
    this.sessions = new SessionSigner(this.settings.app_secret_key, this.passwordHash);
  }

  async login(password: string): Promise<string> {
    if (!this.sessions || !(await checkPassword(password, this.passwordHash)))
      throw new DomainError('unauthorized', 'invalid password');
    return this.sessions.issue(epoch(this.clock.now()));
  }

  isAdmin(cookie: string | undefined | null): boolean {
    return this.sessions?.validate(cookie, epoch(this.clock.now())) ?? false;
  }

  listTokens(): Token[] {
    return this.repository.list().map(tokenView);
  }

  /** 明文仅在创建结果中返回，数据库只存摘要；权限去重后仍须属于允许集合。 */
  createToken(name: string, requested: string[]): Token & { token: string } {
    const scopes = [...new Set(requested)].sort();
    if (!scopes.length || scopes.some((scope) => !SCOPES.includes(scope as Scope))) {
      throw new DomainError('invalid', "scopes must be a non-empty subset of ['us:enqueue', 'us:read']");
    }

    const plaintext = newToken();
    return {
      ...tokenView(this.repository.create(name.trim(), scopes, hashToken(plaintext), this.clock.now())),
      token: plaintext,
    };
  }

  revokeToken(id: bigint): Token {
    const token = this.repository.revoke(id, this.clock.now());
    if (!token) throw new DomainError('not_found', 'unknown token');
    return tokenView(token);
  }

  activeToken(id: bigint, scope?: Scope): Token | null {
    return this.repository.active(id, scope);
  }

  bearer(header: string | undefined, scope: Scope): Token | null {
    const split = header?.indexOf(' ') ?? -1;
    if (!header || split < 0 || header.slice(0, split).toLowerCase() !== 'bearer') return null;

    const credential = header.slice(split + 1).trim();
    return credential ? this.repository.bearer(hashToken(credential), scope) : null;
  }

  /** 媒体允许管理员、只读 Token，或绑定有效只读 Token 的限时签名 URL。 */
  mediaAccess(
    cookie: string | undefined,
    authorization: string | undefined,
    path: string,
    query: URLSearchParams,
  ): void {
    if (this.isAdmin(cookie) || this.bearer(authorization, 'us:read')) return;

    const expires = query.get('exp'),
      token = query.get('tid'),
      signature = query.get('sig');
    // 签名正确还不够，必须重查当前 Token 状态，撤销后旧链接立即失效。
    if (
      expires &&
      token &&
      signature &&
      /^\d+$/.test(expires) &&
      /^\d+$/.test(token) &&
      this.signer.verify(path, Number(expires), BigInt(token), signature, epoch(this.clock.now())) &&
      this.activeToken(BigInt(token), 'us:read')
    )
      return;
    throw new DomainError('unauthorized', 'media access denied');
  }
}

function tokenView(token: Token): Token {
  return { ...token, created_at: apiTime(token.created_at)!, revoked_at: apiTime(token.revoked_at) };
}
