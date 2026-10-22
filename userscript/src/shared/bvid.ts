// F-US-3: local av -> BV conversion (same algorithm as server bili/bvid.py), no API call.

const ALPHABET = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf'
const XOR_CODE = 23442827791579n
const MAX_AID = 1n << 51n
const BASE = 58n

function swap(chars: string[]): void {
  ;[chars[3], chars[9]] = [chars[9]!, chars[3]!]
  ;[chars[4], chars[7]] = [chars[7]!, chars[4]!]
}

export function av2bv(aid: number | bigint): string | null {
  const n = BigInt(aid)
  if (n <= 0n || n >= MAX_AID) return null
  const chars = 'BV1000000000'.split('')
  let value = (MAX_AID | n) ^ XOR_CODE
  for (let i = chars.length - 1; i > 2; i--) {
    chars[i] = ALPHABET[Number(value % BASE)]!
    value /= BASE
  }
  swap(chars)
  return chars.join('')
}

export function aidToBvid(text: string): string | null {
  return /^\d{1,16}$/.test(text) ? av2bv(BigInt(text)) : null
}
