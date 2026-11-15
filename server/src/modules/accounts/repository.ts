import type { Database, SqlRow } from '../../infrastructure/database/database.js';
import { integer, text } from '../../shared/json.js';
import { dbTime } from '../../shared/time.js';

export type AccountMode = 'main' | 'alt';
export type AccountStatus = 'logged_out' | 'active' | 'expired';

/** 持久化账号状态；敏感字段仅保存密文，登录身份和同步目标可以不同。 */
export type Account = {
  id: bigint;
  mode: AccountMode;
  mid: bigint | null;
  target_mid: bigint | null;
  status: AccountStatus;
  cookie_enc: Buffer | null;
  refresh_token_enc: Buffer | null;
  fingerprint_enc: Buffer | null;
  ua: string;
};

function account(row: SqlRow): Account {
  const blob = (key: string) => (Buffer.isBuffer(row[key]) ? (row[key] as Buffer) : null);
  return {
    id: integer(row.id),
    mode: text(row.mode) as AccountMode,
    status: text(row.status) as AccountStatus,
    mid: row.mid === null ? null : integer(row.mid),
    target_mid: row.target_mid === null ? null : integer(row.target_mid),
    cookie_enc: blob('cookie_enc'),
    refresh_token_enc: blob('refresh_token_enc'),
    fingerprint_enc: blob('fingerprint_enc'),
    ua: text(row.ua),
  };
}

/** 按工作模式保留账号记录，当前账号切换和目标身份更新均在短事务内完成。 */
export class AccountsRepository {
  constructor(private readonly db: Database) {}

  private create(mode: AccountMode, ua: string, current: boolean): Account {
    const result = this.db.run('INSERT INTO account (mode,ua,status,is_current,updated_at) VALUES (?,?,?,?,?)', [
      mode,
      ua,
      'logged_out',
      current ? 1 : 0,
      dbTime(),
    ]);
    return this.get(BigInt(result.lastInsertRowid))!;
  }

  get(id: bigint): Account | null {
    const row = this.db.get('SELECT * FROM account WHERE id=?', [id]);
    return row ? account(row) : null;
  }

  initialize(ua: string): Account {
    return this.db.write(() => {
      const row = this.db.get('SELECT * FROM account WHERE is_current=1');
      return row ? account(row) : this.create('main', ua, true);
    });
  }

  /** 主号跟随自身 mid，小号可指定目标；切换模式不删除另一模式的凭证。 */
  switchMode(mode: AccountMode, target: bigint | null, ua: string): Account {
    return this.db.write(() => {
      this.db.run('UPDATE account SET is_current=0,updated_at=?', [dbTime()]);
      const existing = this.db.get('SELECT * FROM account WHERE mode=? ORDER BY id LIMIT 1', [mode]);
      const selected = existing ? account(existing) : this.create(mode, ua, false);
      const mid = mode === 'main' ? selected.mid : (target ?? selected.target_mid);
      this.db.run('UPDATE account SET is_current=1,target_mid=?,updated_at=? WHERE id=?', [mid, dbTime(), selected.id]);
      return this.get(selected.id)!;
    });
  }

  saveFingerprint(id: bigint, blob: Buffer): void {
    this.db.run('UPDATE account SET fingerprint_enc=?,updated_at=? WHERE id=?', [blob, dbTime(), id]);
  }

  saveCredential(id: bigint, cookie: Buffer, token: Buffer | null, mid: bigint | null): void {
    this.db.write(() => {
      const row = this.get(id);
      if (!row) throw new Error(`account ${id} vanished`);

      const nextMid = mid ?? row.mid;
      this.db.run(
        'UPDATE account SET cookie_enc=?,refresh_token_enc=?,status=?,mid=?,target_mid=?,updated_at=? WHERE id=?',
        [
          cookie,
          token,
          'active',
          nextMid,
          row.mode === 'main' && nextMid !== null ? nextMid : row.target_mid,
          dbTime(),
          id,
        ],
      );
    });
  }

  setStatus(id: bigint, status: AccountStatus): void {
    this.db.run('UPDATE account SET status=?,updated_at=? WHERE id=?', [status, dbTime(), id]);
  }

  setIdentity(id: bigint, mid: bigint | null): void {
    this.db.write(() => {
      const row = this.get(id);
      if (row && row.mid !== mid) {
        this.db.run('UPDATE account SET mid=?,target_mid=?,updated_at=? WHERE id=?', [
          mid,
          row.mode === 'main' ? mid : row.target_mid,
          dbTime(),
          id,
        ]);
      }
    });
  }
}
