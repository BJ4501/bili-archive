// Minimal encoder for bilibili's DmSegMobileReply (fields per bilibili-API-collect dm.proto).

export interface DanmakuElem {
  id: number
  progress: number
  mode: number
  fontsize: number
  color: number
  midHash: string
  content: string
  ctime: number
}

function varint(value: number | bigint): number[] {
  let n = BigInt(value)
  const out: number[] = []
  do {
    let byte = Number(n & 0x7fn)
    n >>= 7n
    if (n > 0n) byte |= 0x80
    out.push(byte)
  } while (n > 0n)
  return out
}

const tag = (field: number, wire: number): number[] => varint((field << 3) | wire)
const intField = (field: number, value: number): number[] => (value ? [...tag(field, 0), ...varint(value)] : [])

function bytesField(field: number, bytes: Uint8Array | number[]): number[] {
  return [...tag(field, 2), ...varint(bytes.length), ...bytes]
}

const strField = (field: number, value: string): number[] =>
  value ? bytesField(field, new TextEncoder().encode(value)) : []

export function encodeElem(e: DanmakuElem): number[] {
  return [
    ...intField(1, e.id),
    ...intField(2, e.progress),
    ...intField(3, e.mode),
    ...intField(4, e.fontsize),
    ...intField(5, e.color),
    ...strField(6, e.midHash),
    ...strField(7, e.content),
    ...intField(8, e.ctime),
    ...intField(11, 0),
    ...strField(12, String(e.id)),
  ]
}

export function encodeSegment(elems: DanmakuElem[]): Buffer {
  return Buffer.from(elems.flatMap((e) => bytesField(1, encodeElem(e))))
}
