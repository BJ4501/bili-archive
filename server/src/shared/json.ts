import { parse, stringify } from 'lossless-json';

export type JsonPrimitive = null | boolean | number | bigint | string;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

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

export function stringifyJson(value: unknown, space?: number): string {
  const text = stringify(value, undefined, space);
  if (text === undefined) throw new TypeError('value is not JSON serializable');
  return text;
}

export function object(value: unknown): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('expected a JSON object');
  }
  return value as JsonObject;
}

export function optionalObject(value: unknown): JsonObject {
  return value === null || value === undefined ? {} : object(value);
}

export function array(value: unknown): JsonValue[] {
  return Array.isArray(value) ? (value as JsonValue[]) : [];
}

export function text(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

export function integer(value: unknown): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new RangeError('integer precision was lost before conversion');
  }
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new TypeError('expected an integer');
  }
  return BigInt(value);
}

export function number(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  const result = Number(value);
  if (!Number.isFinite(result) || (typeof value === 'bigint' && !Number.isSafeInteger(result))) {
    throw new RangeError('number is out of range');
  }
  return result;
}
