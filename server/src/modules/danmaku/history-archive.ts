import { readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { decompress, compress, type Storage } from '../../infrastructure/storage/storage.js';
import { DecodeError, decodeSegment, segmentFields } from '../../integrations/bilibili/danmaku.js';
import { array, integer, object, text } from '../../shared/json.js';
import { stamp } from '../../shared/time.js';

const HISTORY_FILE = /^(\d{8}T\d{12}Z)\.history\.(\d{4}-\d{2})(-\d{2})?\.pb\.zst$/;

function fields(content: Buffer): [number, Buffer][] | null {
  if (!content.length || content[0] === 123) return null;
  try {
    decodeSegment(content);
    return segmentFields(content);
  } catch (error) {
    if (error instanceof DecodeError) return null;
    throw error;
  }
}

/** 用原始 wire 字段合并月归档，替换重复弹幕但不丢失 protobuf 未知字段。 */
export function mergeSegments(contents: Iterable<Buffer>): Buffer | null {
  const elements = new Map<string, Buffer>(),
    others = new Map<string, Buffer>();
  let valid = false;
  for (const content of contents) {
    const parsed = fields(content);
    if (parsed === null) continue;
    valid = true;
    for (const [field, raw] of parsed) {
      if (field === 1) {
        const elem = object(array(decodeSegment(raw).elems)[0]),
          id = integer(elem.id),
          stringId = text(elem.idStr);
        const key =
          id !== 0n ? `id:${id}` : /^\d+$/.test(stringId) ? `id:${integer(stringId)}` : `raw:${raw.toString('hex')}`;
        // 同 ID 保留后读取的版本，没有可用 ID 时按原始字段字节去重。
        elements.set(key, raw);
      } else {
        const key = raw.toString('hex');
        others.delete(key);
        others.set(key, raw);
      }
    }
  }

  return valid ? Buffer.concat([...elements.values(), ...others.values()]) : null;
}

/** 合并可读的日/月分片后原子写入月归档；不可读目标拒绝覆盖，旧分片仅在成功后清理。 */
export async function archiveHistoryDay(
  storage: Storage,
  bvid: string,
  cid: bigint,
  fetchedAt: string,
  day: string,
  content: Buffer,
): Promise<string | null> {
  const directory = storage.danmakuDir(bvid, cid),
    month = day.slice(0, 7);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    names = [];
  }

  const existing = names
    .flatMap((name) => {
      const match = HISTORY_FILE.exec(name);
      return match?.[2] === month ? [{ path: join(directory, name), stamp: match[1]!, monthly: !match[3] }] : [];
    })
    .sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : Number(a.monthly) - Number(b.monthly)));

  const bodies = new Map<string, Buffer | null>();
  for (const entry of existing) {
    try {
      bodies.set(entry.path, await decompress(await readFile(entry.path)));
    } catch {
      bodies.set(entry.path, null);
    }
  }

  const merged = mergeSegments([...bodies.values()].filter((body): body is Buffer => body !== null).concat(content));
  if (merged === null) return null;

  // 沿用既有月文件或最早日文件的时间前缀，避免每次回填都生成一个新的月文件。
  const prefix = existing.filter((entry) => entry.monthly)[0]?.stamp ?? existing[0]?.stamp ?? stamp(fetchedAt);
  const target = storage.danmakuHistoryMonthPath(bvid, cid, prefix, month),
    old = bodies.get(target);
  if (old === null || (old && old.length > 0 && fields(old) === null))
    throw new Error(`cannot replace unreadable history archive: ${basename(target)}`);

  await storage.writeBytes(target, await compress(merged));
  // 无法解压或解析的旧文件保留，不能把尚未合入月归档的数据当作冗余副本删除。
  for (const [path, body] of bodies)
    if (path !== target && body !== null && (!body.length || fields(body) !== null)) await rm(path, { force: true });
  return target;
}
