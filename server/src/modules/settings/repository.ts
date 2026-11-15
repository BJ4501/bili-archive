import { RUNTIME_KEYS } from '../../config/settings.js';
import { jsonColumn } from '../../infrastructure/database/codec.js';
import type { Database } from '../../infrastructure/database/database.js';
import { stringifyJson, type JsonObject, type JsonValue } from '../../shared/json.js';
import { dbTime } from '../../shared/time.js';

/** 内部状态与运行覆盖共用设置表，对外的覆盖项只枚举 RUNTIME_KEYS。 */
export class SettingsRepository {
  constructor(private readonly db: Database) {}

  value(key: string): JsonValue {
    return jsonColumn(this.db.get('SELECT value_json FROM setting WHERE key = ?', [key])?.value_json);
  }

  put(key: string, value: JsonValue): void {
    this.db.run(
      'INSERT INTO setting (key,value_json,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at',
      [key, stringifyJson(value), dbTime()],
    );
  }

  overrides(): JsonObject {
    const rows = this.db.all('SELECT key,value_json FROM setting');
    return Object.fromEntries(
      rows
        .filter((row) => RUNTIME_KEYS.includes(String(row.key) as (typeof RUNTIME_KEYS)[number]))
        .map((row) => [String(row.key), jsonColumn(row.value_json)]),
    );
  }

  /** 先校验完整合并结果，再仅写本次变更；null 删除覆盖行，任一错误回滚整批。 */
  update(changes: JsonObject, validate: (overrides: JsonObject) => JsonObject): void {
    this.db.write(() => {
      const values = Object.fromEntries(
        Object.entries({ ...this.overrides(), ...changes }).filter(([, value]) => value !== null),
      );
      const serialized = validate(values);

      for (const [key, value] of Object.entries(changes)) {
        if (value === null) this.db.run('DELETE FROM setting WHERE key = ?', [key]);
        else this.put(key, serialized[key]!);
      }
    });
  }
}
