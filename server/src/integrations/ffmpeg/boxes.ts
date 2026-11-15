import { open } from 'node:fs/promises';

export class BoxError extends Error {}

/** MP4 box 的文件位置，size 包含头部，生成字节范围时使用闭区间末端。 */
export interface Box {
  type: string;
  offset: number;
  size: number;
}
const end = (box: Box) => box.offset + box.size - 1;
const range = (box: Box) => `${box.offset}-${end(box)}`;
// stsd 和视频 sample entry 含固定前缀，跳过后才是 avcC/hvcC/av1C 等子 box。
const SAMPLE_SKIP: Record<string, number> = { stsd: 8, avc1: 78, avc3: 78, hvc1: 78, hev1: 78, av01: 78 };

/** 只读顶层 box 头，验证大文件时不把 mdat 全部载入内存。 */
export async function topLevelBoxes(path: string): Promise<Box[]> {
  const handle = await open(path, 'r');
  try {
    const total = (await handle.stat()).size,
      boxes: Box[] = [],
      header = Buffer.alloc(16);

    for (let offset = 0; offset < total;) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) throw new BoxError(`truncated box header at ${offset}`);

      // size=1 使用后续 64 位长度，size=0 延伸到文件末尾，二者都不是普通 box 大小。
      let size = header.readUInt32BE(0);
      if (size === 1) {
        if (bytesRead < 16) throw new BoxError(`truncated largesize at ${offset}`);
        size = Number(header.readBigUInt64BE(8));
      } else if (size === 0) size = total - offset;
      if (size < 8 || offset + size > total) throw new BoxError(`bad box size ${size} at ${offset}`);
      boxes.push({ type: header.toString('latin1', 4, 8), offset, size });
      offset += size;
    }
    return boxes;
  } finally {
    await handle.close();
  }
}

/** 初始化范围覆盖文件开头至 moov 末尾，索引范围取 sidx；缺失任一结构时报错。 */
export async function deriveSegmentBase(path: string): Promise<{ initialization: string; index_range: string }> {
  const boxes = await topLevelBoxes(path),
    moov = boxes.find((box) => box.type === 'moov'),
    sidx = boxes.find((box) => box.type === 'sidx');
  if (!moov || !sidx) throw new BoxError('missing moov or sidx');
  return { initialization: `0-${end(moov)}`, index_range: range(sidx) };
}

/** 上游缺少任一范围时不拒绝；结构或范围不匹配返回 false，文件 I/O 错误仍上抛。 */
export async function verifySegmentBase(
  path: string,
  initialization: string | null,
  indexRange: string | null,
): Promise<boolean> {
  if (!initialization || !indexRange) return true;

  let boxes: Box[];
  try {
    boxes = await topLevelBoxes(path);
  } catch (error) {
    if (error instanceof BoxError) return false;
    throw error;
  }

  const [start, stop] = initialization.split('-').map(Number),
    index = boxes.find((box) => box.type === 'sidx');
  return start === 0 && boxes.some((box) => end(box) === stop) && Boolean(index && range(index) === indexRange);
}

function findBox(buffer: Buffer, path: string[]): Buffer | null {
  for (let offset = 0; offset + 8 <= buffer.length;) {
    let size = buffer.readUInt32BE(offset),
      header = 8;
    if (size === 1) {
      if (offset + 16 > buffer.length) return null;
      size = Number(buffer.readBigUInt64BE(offset + 8));
      header = 16;
    }
    if (size < 8 || offset + size > buffer.length) return null;

    const type = buffer.toString('latin1', offset + 4, offset + 8);
    if (type === path[0]) {
      const payload = buffer.subarray(offset + header, offset + size);
      if (path.length === 1) return payload;
      const found = findBox(payload.subarray(SAMPLE_SKIP[type] ?? 0), path.slice(1));
      if (found) return found;
    }
    offset += size;
  }
  return null;
}

/** RFC 6381 的 HEVC compatibility 位序与配置记录相反，不能直接转十六进制。 */
export function codecString(init: Buffer, codec: string, profile?: string): string {
  const path = ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd'];
  if (codec === 'h264')
    for (const entry of ['avc1', 'avc3']) {
      const config = findBox(init, [...path, entry, 'avcC']);
      if (config && config.length >= 4) return `avc1.${config.subarray(1, 4).toString('hex').toUpperCase()}`;
    }
  if (codec === 'hevc')
    for (const entry of ['hvc1', 'hev1']) {
      const config = findBox(init, [...path, entry, 'hvcC']);
      if (config && config.length >= 13) {
        const space = (config[1]! >> 6) & 3,
          tier = (config[1]! >> 5) & 1 ? 'H' : 'L',
          profile = config[1]! & 31;
        const reversed = Number.parseInt(
          config.readUInt32BE(2).toString(2).padStart(32, '0').split('').reverse().join(''),
          2,
        );
        // RFC 6381 允许省略约束字段的尾部零字节，不能反向裁掉有意义的前导字节。
        const constraints = [...config.subarray(6, 12)];
        while (constraints.at(-1) === 0) constraints.pop();
        return [
          entry,
          `${space ? 'ABC'[space - 1] : ''}${profile}`,
          reversed.toString(16).toUpperCase(),
          `${tier}${config[12]}`,
          ...constraints.map((value) => value.toString(16).toUpperCase()),
        ].join('.');
      }
    }

  if (codec === 'av1') {
    const config = findBox(init, [...path, 'av01', 'av1C']);
    if (config && config.length >= 3) {
      const profile = (config[1]! >> 5) & 7,
        level = config[1]! & 31,
        tier = (config[2]! >> 7) & 1 ? 'H' : 'M';
      // twelve_bit 优先于 high_bitdepth，分别映射为 12、10、8 位。
      const depth = (config[2]! >> 5) & 1 ? 12 : (config[2]! >> 6) & 1 ? 10 : 8;
      return `av01.${profile}.${String(level).padStart(2, '0')}${tier}.${String(depth).padStart(2, '0')}`;
    }
  }

  if (codec === 'aac') return profile === 'HE-AAC' ? 'mp4a.40.5' : profile === 'HE-AACv2' ? 'mp4a.40.29' : 'mp4a.40.2';
  throw new BoxError(`unsupported codec ${codec}`);
}
