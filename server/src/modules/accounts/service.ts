import { CredentialCipher, DecryptionError } from '../../infrastructure/crypto/credentials.js';
import * as auth from '../../integrations/bilibili/auth.js';
import { DEFAULT_UA, type BiliClient } from '../../integrations/bilibili/client.js';
import { Credential, Fingerprint, parseCookieText } from '../../integrations/bilibili/credentials.js';
import { BiliError } from '../../integrations/bilibili/errors.js';
import { Mutex } from '../../shared/async.js';
import { DomainError } from '../../shared/errors.js';
import { object, type JsonObject } from '../../shared/json.js';
import type { SettingsService } from '../settings/service.js';
import type { Account, AccountMode, AccountStatus, AccountsRepository } from './repository.js';

const ALT_NOTICE = '小号模式只能拉取公开收藏夹：需要主号把目标收藏夹设为公开';
export { ALT_NOTICE as ALT_MODE_NOTICE };
const NO_REFRESH_NOTICE = '未提供 refresh_token，已禁用自动刷新；Cookie 过期后需要重新导入或扫码';
const RELOGIN_NOTICE = 'Cookie 自动刷新失败，请重新扫码登录';
type Runtime = {
  uname: string;
  vip: number;
  last_check_at: number | null;
  last_check_error: string;
  refresh_error: string;
  warnings: string[];
};
const emptyRuntime = (): Runtime => ({
  uname: '',
  vip: 0,
  last_check_at: null,
  last_check_error: '',
  refresh_error: '',
  warnings: [],
});

/** 每种模式保留独立密文，扫码结果写回发起扫码的账号而非当前切换后的账号。 */
export class AccountsService {
  private id: bigint | null = null;
  private runtime = emptyRuntime();
  private readonly pendingQr = new Map<string, { accountId: bigint; created: number }>();
  private readonly modeLock = new Mutex();
  private readonly refreshLock = new Mutex();

  constructor(
    private readonly repository: AccountsRepository,
    private readonly cipher: CredentialCipher,
    readonly client: BiliClient,
    private readonly values: SettingsService,
  ) {
    client.onFingerprintChange = (fingerprint) => {
      if (this.id !== null)
        this.repository.saveFingerprint(this.id, this.encrypt(fingerprint.toJson(), this.id, 'fingerprint'));
    };
    client.onCircuitChange = (snapshot) => this.values.put('bili.circuit', snapshot);
  }

  /** 从数据库恢复当前账号及熔断状态，不在启动阶段请求远端验证登录。 */
  start(): void {
    const selected = this.repository.initialize(DEFAULT_UA),
      circuit = this.values.value('bili.circuit');
    if (circuit) this.client.breaker.restore(object(circuit));
    this.load(selected);
  }

  /** 只表示已加载凭证，真实有效性由 checkLogin 确认。 */
  get loggedIn(): boolean {
    return this.client.credential !== null;
  }

  get refreshError(): string {
    return this.runtime.refresh_error;
  }

  current(): Account {
    const value = this.id === null ? null : this.repository.get(this.id);
    if (!value) throw new Error('account service not started');
    return value;
  }

  private decrypt(blob: Buffer | null, id: bigint, purpose: string): string | null {
    if (!blob) return null;

    try {
      return this.cipher.decrypt(blob, `account:${id}:${purpose}`).toString('utf8');
    } catch (error) {
      if (!(error instanceof DecryptionError)) throw error;
      // 解密失败只记录账号和用途，不把凭证内容或密文带入日志。
      this.client.logger.error({ account_id: String(id), purpose }, 'cannot decrypt account; APP_SECRET_KEY changed?');
      return null;
    }
  }

  // AAD 绑定账号和字段用途，密文不能在不同账号或字段之间互换。
  private encrypt(value: string, id: bigint, purpose: string): Buffer {
    return this.cipher.encrypt(value, `account:${id}:${purpose}`);
  }

  private load(account: Account): void {
    this.id = account.id;
    const raw = this.decrypt(account.fingerprint_enc, account.id, 'fingerprint');
    let credential: Credential | null = null;
    if (account.status === 'active') {
      const cookie = this.decrypt(account.cookie_enc, account.id, 'cookie');
      const token = this.decrypt(account.refresh_token_enc, account.id, 'refresh_token');
      if (cookie) credential = Credential.fromStored(cookie, token);
    }

    this.client.use(account.ua, raw ? Fingerprint.fromJson(raw) : new Fingerprint(), credential);
    this.runtime = emptyRuntime();
  }

  private saveCredential(id: bigint, credential: Credential): void {
    this.repository.saveCredential(
      id,
      this.encrypt(credential.cookiesJson(), id, 'cookie'),
      credential.refreshToken === null ? null : this.encrypt(credential.refreshToken, id, 'refresh_token'),
      credential.mid,
    );
    if (this.id === id) this.client.credential = credential;
  }

  private setStatus(status: AccountStatus): void {
    this.repository.setStatus(this.current().id, status);
    if (status !== 'active') this.client.credential = null;
  }

  async switchMode(mode: AccountMode, target: bigint | null = null): Promise<void> {
    await this.modeLock.run(() => this.load(this.repository.switchMode(mode, target, DEFAULT_UA)));
  }

  /** 票据记录所属账号，后续扫码结果按票据归属写入，不跟随轮询时的当前账号。 */
  async startQr(): Promise<auth.QrTicket & { expires_in: number }> {
    const ticket = await auth.qrGenerate(this.client),
      now = this.client.now();
    for (const [key, entry] of this.pendingQr)
      if (now - entry.created >= auth.QR_TTL_SECONDS) this.pendingQr.delete(key);
    this.pendingQr.set(ticket.key, { accountId: this.current().id, created: now });
    return { ...ticket, expires_in: auth.QR_TTL_SECONDS };
  }

  async pollQr(key: string): Promise<auth.QrResult> {
    const pending = this.pendingQr.get(key);
    if (!pending) throw new DomainError('not_found', 'unknown or expired qrcode');

    const result = await auth.qrPoll(this.client, key);
    if (result.state === 'success' || result.state === 'expired') this.pendingQr.delete(key);
    if (result.credential) {
      this.saveCredential(pending.accountId, result.credential);
      if (pending.accountId === this.id) await this.checkLogin();
    }
    return result;
  }

  /** 先保存导入凭证，再校验登录；校验告警通过返回值报告，不撤回已保存的凭证。 */
  async importCookies(value: string, refreshToken: string | null = null): Promise<string[]> {
    const credential = new Credential(parseCookieText(value), refreshToken?.trim() || null);
    this.saveCredential(this.current().id, credential);
    const warnings = credential.refreshToken ? [] : [NO_REFRESH_NOTICE];
    if (!(await this.checkLogin()) || this.runtime.last_check_error)
      warnings.push(this.runtime.last_check_error || 'Cookie 无效或已过期');
    this.runtime.warnings = warnings;
    return warnings;
  }

  /** 远端不可达时保留凭证并返回 true，错误另记状态；只有明确未登录才标记过期。 */
  async checkLogin(signal?: AbortSignal): Promise<boolean> {
    if (!this.client.credential) return false;

    this.runtime.last_check_at = this.client.now();
    let info: Awaited<ReturnType<typeof auth.loginInfo>>;

    try {
      info = await auth.loginInfo(this.client, signal);
    } catch (error) {
      if (!(error instanceof BiliError)) throw error;
      this.runtime.last_check_error = error.message;
      this.client.logger.warn({ err: error }, 'login check failed');
      return true;
    }

    this.runtime.last_check_error = '';
    if (!info.is_login) {
      this.runtime.last_check_error = '登录已失效';
      this.setStatus('expired');
      return false;
    }

    this.runtime.uname = info.uname;
    this.runtime.vip = info.vip;
    this.repository.setIdentity(this.current().id, info.mid);
    return true;
  }

  /** 刷新请求串行执行，避免并发修改凭证；可预期的刷新失败记入状态并返回 false。 */
  async refreshIfNeeded(force = false, signal?: AbortSignal): Promise<boolean> {
    return this.refreshLock.run(async () => {
      const credential = this.client.credential;
      if (!credential?.refreshToken) return false;

      let refreshed: Credential;
      try {
        const info = await auth.cookieInfo(this.client, signal);
        if (!info.refresh && !force) return false;
        refreshed = await auth.refreshCookie(this.client, credential, signal);
      } catch (error) {
        if (!(error instanceof auth.RefreshError || error instanceof BiliError)) throw error;
        this.runtime.refresh_error =
          error instanceof auth.RefreshError ? `${RELOGIN_NOTICE}（${error.message}）` : error.message;
        this.client.logger.warn({ err: error }, 'cookie refresh failed');
        return false;
      }

      this.saveCredential(this.current().id, refreshed);
      this.runtime.refresh_error = '';
      return true;
    });
  }

  /** 只暴露账号状态和告警，不返回 Cookie、refresh_token 或设备指纹明文。 */
  status(): JsonObject {
    const account = this.current(),
      credential = this.client.credential,
      notices = [...this.runtime.warnings];
    if (account.mode === 'alt') notices.push(ALT_NOTICE);
    if (credential && !credential.refreshToken) notices.push(NO_REFRESH_NOTICE);
    if (this.runtime.refresh_error) notices.push(this.runtime.refresh_error);

    return {
      account_id: account.id,
      mode: account.mode,
      status: account.status,
      logged_in: Boolean(credential),
      mid: account.mid,
      target_mid: account.target_mid,
      uname: this.runtime.uname,
      vip: this.runtime.vip,
      ua: account.ua,
      auto_refresh: Boolean(credential?.refreshToken),
      last_check_at: this.runtime.last_check_at,
      last_check_error: this.runtime.last_check_error,
      fingerprint: {
        activated: this.client.fingerprint.activated,
        ticket_expires: this.client.fingerprint.ticket_expires || null,
      },
      wbi_keys_day: this.client.wbiKeys?.day ?? null,
      circuit: this.client.breaker.status(),
      rate_limit_rps: this.client.limiter.rate,
      notices: [...new Set(notices)],
    };
  }
}
