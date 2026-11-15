import { parse, stringify } from 'lossless-json';

/** 内部 JSON 值允许 bigint，必须使用配套解析器和序列化器保留大整数。 */
export type JsonPrimitive = null | boolean | number | bigint | string;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/** 十进制整数字面量超出安全范围时保留为 bigint，其余数值拒绝非有限结果。 */
export function parseJson(text: string): JsonValue {
  return parse(text, undefined, {
    parseNumber: (raw) => {
      if (/^-?\d+$/.test(raw)) {
        const integer = BigInt(raw);
        return integer >= BigInt(Number.MIN_SAFE_INTEGER) && integer <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(integer)
          : integer;
      }

      const value = Number(raw);
      if (!Number.isFinite(value)) throw new RangeError('JSON number is out of range');
      return value;
    },
  }) as JsonValue;
}

/** bigint 输出为 JSON 数字而非字符串；顶层值无法序列化时抛出 TypeError。 */
export function stringifyJson(value: unknown, space?: number): string {
  const text = stringify(value, undefined, space);
  if (text === undefined) throw new TypeError('value is not JSON serializable');
  return text;
}

/** 只校验顶层为非空对象且不是数组，不递归验证内部字段；形状错误抛出 TypeError。 */
export function object(value: unknown): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('expected a JSON object');
  }
  return value as JsonObject;
}

/** 仅缺失值替换为空对象，其他非法形状仍交给 object 报错。 */
export function optionalObject(value: unknown): JsonObject {
  return value === null || value === undefined ? {} : object(value);
}

/** 非数组回退为空列表，用于读取远端可缺失的集合字段。 */
export function array(value: unknown): JsonValue[] {
  return Array.isArray(value) ? (value as JsonValue[]) : [];
}

export function text(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

/** 拒绝已经丢失精度的 number，不能通过转成 bigint 修复被舍入的标识符。 */
export function integer(value: unknown): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new RangeError('integer precision was lost before conversion');
  }
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new TypeError('expected an integer');
  }

  return BigInt(value);
}

/** 缺失值使用默认值；非有限结果或超出安全范围的 bigint 拒绝转换。 */
export function number(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;

  const result = Number(value);
  if (!Number.isFinite(result) || (typeof value === 'bigint' && !Number.isSafeInteger(result))) {
    throw new RangeError('number is out of range');
  }
  return result;
}
