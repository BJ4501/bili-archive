import { jsonColumn } from '../../infrastructure/database/codec.js';
import type { Database, SqlRow } from '../../infrastructure/database/database.js';
import { array, integer, text, stringifyJson } from '../../shared/json.js';
import { dbTime, fromDbTime, optionalTime } from '../../shared/time.js';

/** Token 的公开元信息，不包含数据库摘要或可认证的明文。 */
export type Token = {
  id: bigint;
  name: string;
  scopes: string[];
  created_at: string;
  revoked_at: string | null;
  active: boolean;
};

function token(row: SqlRow): Token {
  return {
    id: integer(row.id),
    name: text(row.name),
    scopes: array(jsonColumn(row.scopes)).map((value) => text(value)),
    created_at: fromDbTime(text(row.created_at)),
    revoked_at: optionalTime(row.revoked_at),
    active: row.revoked_at === null,
  };
}

/** 只持久化 Token 摘要，读取凭证时同时检查撤销状态和所需权限。 */
export class AuthRepository {
  constructor(private readonly db: Database) {}

  list(): Token[] {
    return this.db.all('SELECT * FROM api_token ORDER BY id').map(token);
  }

  create(name: string, scopes: string[], hash: string, now: string): Token {
    return this.db.write(() => {
      const result = this.db.run('INSERT INTO api_token (name,scopes,hash,created_at) VALUES (?,?,?,?)', [
        name,
        stringifyJson(scopes),
        hash,
        dbTime(now),
      ]);
      return token(this.db.get('SELECT * FROM api_token WHERE id=?', [result.lastInsertRowid])!);
    });
  }

  /** 幂等撤销并保留首次撤销时间，未知 ID 返回 null。 */
  revoke(id: bigint, now: string): Token | null {
    return this.db.write(() => {
      this.db.run('UPDATE api_token SET revoked_at=? WHERE id=? AND revoked_at IS NULL', [dbTime(now), id]);
      const row = this.db.get('SELECT * FROM api_token WHERE id=?', [id]);
      return row ? token(row) : null;
    });
  }

  active(id: bigint, scope?: string): Token | null {
    const row = this.db.get('SELECT * FROM api_token WHERE id=? AND revoked_at IS NULL', [id]);
    const value = row ? token(row) : null;
    return value && (!scope || value.scopes.includes(scope)) ? value : null;
  }

  bearer(hash: string, scope: string): Token | null {
    const row = this.db.get('SELECT * FROM api_token WHERE hash=? AND revoked_at IS NULL', [hash]);
    const value = row ? token(row) : null;
    return value?.scopes.includes(scope) ? value : null;
  }
}
