import { parseJson, type JsonPrimitive, type JsonValue } from '../../shared/json.js';
import type { SqlValue } from './database.js';

/** SQLite 的 JSON 列采用 NUMERIC affinity，标量整数不能按字符串盲目解析。 */
export function jsonColumn(value: SqlValue | undefined): JsonValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return parseJson(value);
  if (Buffer.isBuffer(value)) return parseJson(value.toString('utf8'));
  if (typeof value === 'bigint' && value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER))
    return Number(value);
  return value;
}

/** 标量列保留 bigint，缺失值转 null；二进制列必须由专用解码流程处理。 */
export function scalar(value: SqlValue | undefined): JsonPrimitive {
  if (Buffer.isBuffer(value)) throw new TypeError('binary column cannot be exposed as a JSON scalar');
  return value ?? null;
}
