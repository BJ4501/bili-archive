import { createHash } from 'node:crypto';
import { integer, object, text, type JsonObject } from '../../shared/json.js';
import type { HttpParameters } from '../../infrastructure/http/transport.js';

const ALPHABET = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf';
const XOR_CODE = 23442827791579n,
  MAX_AID = 1n << 51n;
const MIXIN_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41,
  13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34,
  44, 52,
];
export const isBvid = (value: string): boolean => /^BV1[1-9A-HJ-NP-Za-km-z]{9}$/.test(value);
function swap(chars: string[]): void {
  [chars[3], chars[9]] = [chars[9]!, chars[3]!];
  [chars[4], chars[7]] = [chars[7]!, chars[4]!];
}
export function bv2av(bvid: string): bigint {
  if (!isBvid(bvid)) throw new TypeError('invalid bvid');
  const chars = [...bvid];
  swap(chars);
  let value = 0n;
  for (const character of chars.slice(3)) value = value * 58n + BigInt(ALPHABET.indexOf(character));
  return (value & (MAX_AID - 1n)) ^ XOR_CODE;
}
export function av2bv(aid: bigint | number | string): string {
  const id = integer(aid);
  if (id <= 0 || id >= MAX_AID) throw new RangeError('aid out of range');
  const chars = [...'BV1000000000'];
  let value = (MAX_AID | id) ^ XOR_CODE;
  for (let index = chars.length - 1; index > 2; index--) {
    chars[index] = ALPHABET[Number(value % 58n)]!;
    value /= 58n;
  }
  swap(chars);
  return chars.join('');
}

export interface WbiKeys {
  img_key: string;
  sub_key: string;
  day: string;
}
export function mixinKey(img: string, sub: string): string {
  const raw = img + sub;
  if (raw.length < 64) throw new TypeError('invalid WBI keys');
  return MIXIN_TABLE.slice(0, 32)
    .map((index) => raw[index])
    .join('');
}
export function keyFromUrl(url: string): string {
  return url.split('/').at(-1)!.split('.')[0]!;
}
export function keysFromNav(data: JsonObject, day: string): WbiKeys {
  const wbi = object(data.wbi_img);
  return { img_key: keyFromUrl(text(wbi.img_url)), sub_key: keyFromUrl(text(wbi.sub_url)), day };
}
export function signWbi(
  params: HttpParameters,
  mixin: string,
  timestamp = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const clean: Record<string, string> = {};
  const input: HttpParameters = { ...params, wts: timestamp };
  for (const key of Object.keys(input)
    .filter((key) => key !== 'w_rid')
    .sort()) {
    const value = input[key];
    clean[key] = (
      value === null ? 'None' : value === true ? 'True' : value === false ? 'False' : String(value)
    ).replace(/[!'()*]/g, '');
  }
  const quote = (value: string) =>
    encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const query = Object.entries(clean)
    .map(([key, value]) => `${quote(key)}=${quote(value)}`)
    .join('&');
  clean.w_rid = createHash('md5')
    .update(query + mixin)
    .digest('hex');
  return clean;
}
