import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { stamp } from '../../shared/time.js';
import type { Database } from './database.js';

/** 使用 SQLite 在线备份包含 WAL 中已提交的数据，最终文件只在备份完成后可见。 */
export async function backupDatabase(db: Database, directory: string, label: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const destination = join(directory, `app-${label}-${stamp()}.db`);
  const partial = `${destination}.partial`;

  try {
    await db.connection.backup(partial);
    await rename(partial, destination);
    return destination;
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

/** 每 23 小时至多备份一次，仅清理 daily 备份，保留迁移前备份。 */
export async function dailyBackup(
  db: Database,
  directory: string,
  now = Date.now() / 1000,
  keep = 7,
): Promise<string | null> {
  await mkdir(directory, { recursive: true });
  const existing = (await readdir(directory))
    .filter((name) => name.startsWith('app-daily-') && name.endsWith('.db'))
    .sort();
  if (existing.length && now - (await stat(join(directory, existing.at(-1)!))).mtimeMs / 1000 < 23 * 3600) return null;

  const path = await backupDatabase(db, directory, 'daily');
  // 只在新备份完整落盘后淘汰旧备份，失败不能先减少可恢复副本。
  const all = (await readdir(directory)).filter((name) => name.startsWith('app-daily-') && name.endsWith('.db')).sort();
  for (const name of keep > 0 ? all.slice(0, -keep) : all) await rm(join(directory, name), { force: true });

  return path;
}
