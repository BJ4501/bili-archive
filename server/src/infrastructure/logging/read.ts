import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseJson, text, type JsonObject } from '../../shared/json.js';
import { epoch, utc } from '../../shared/time.js';

const LEVELS: Record<string, number> = {
  NOTSET: 0,
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
  FATAL: 50,
};

/** 将新旧日志级别名称映射为同一比较值，未知名称抛出 RangeError。 */
export function parseLevel(value: string): number {
  const level = LEVELS[value.trim().toUpperCase()];
  if (level === undefined) throw new RangeError(`unknown log level '${value}'`);
  return level;
}

/** 兼容旧 JSON 行与按日轮转文件；坏的截断行不影响其余日志，返回顺序为最新优先。 */
export async function readLogs(
  directory: string,
  level: number,
  since: string | undefined,
  limit: number,
): Promise<JsonObject[]> {
  let files;
  try {
    files = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  // 当前文件优先，轮转文件按日期倒序；不依赖文件系统的目录遍历顺序。
  const day = (name: string) =>
    name === 'app.log' ? '9999-12-31' : (/^app\.log\.(\d{4}-\d{2}-\d{2})(?:\.\d+)?$/.exec(name)?.[1] ?? '0001-01-01');
  const result: JsonObject[] = [];
  for (const file of files
    .filter((file) => file.isFile() && file.name.startsWith('app.log'))
    .sort((a, b) => day(b.name).localeCompare(day(a.name)))) {
    const lines = (await readFile(join(directory, file.name), 'utf8')).split(/\r?\n/);
    for (const line of lines.reverse()) {
      let entry;
      try {
        entry = parseJson(line);
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof RangeError) continue;
        throw error;
      }

      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !entry.ts) continue;
      if (parseLevel(text(entry.level, 'NOTSET')) < level || (since && epoch(utc(text(entry.ts))) < epoch(since)))
        continue;
      result.push(entry);
      if (result.length >= limit) return result;
    }
  }

  return result;
}
