import { readFile } from 'node:fs/promises';
import { backupDatabase } from './backup.js';
import type { Database } from './database.js';

export const revisions = Array.from({ length: 13 }, (_, index) => String(index + 1).padStart(4, '0'));
export const HEAD_REVISION = '0013';

/** 沿用旧库的 Alembic 版本表；无版本返回 null，多分支版本拒绝自动升级。 */
export function currentRevision(db: Database): string | null {
  if (!db.get("SELECT name FROM sqlite_schema WHERE type='table' AND name='alembic_version'")) return null;

  const rows = db.all<{ version_num: string }>('SELECT version_num FROM alembic_version');
  if (rows.length > 1) throw new Error('unsupported multiple database revisions');
  return rows[0]?.version_num ?? null;
}

/** 备份后在单个事务中顺序升级；无版本的非空库拒绝迁移，不猜测其表结构。 */
export async function migrate(db: Database, backupDirectory: string): Promise<string | null> {
  const current = currentRevision(db);
  if (current === HEAD_REVISION) return null;
  if (current !== null && !revisions.includes(current)) throw new Error(`unsupported database revision: ${current}`);

  const hasData = Boolean(
    db.get(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'alembic_version' LIMIT 1",
    ),
  );
  if (current === null && hasData) throw new Error('unsupported unversioned non-empty database');

  // 文件读取和备份都在写事务外完成，事务内部不能跨越 await。
  const pending = revisions.slice(current === null ? 0 : revisions.indexOf(current) + 1);
  const statements = await Promise.all(
    pending.map(async (version) => ({
      version,
      sql: await readFile(new URL(`../../../migrations/${version}.sql`, import.meta.url), 'utf8'),
    })),
  );
  const backup =
    current !== null || hasData ? await backupDatabase(db, backupDirectory, `premigrate-${current ?? 'none'}`) : null;

  db.write(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS alembic_version (
      version_num VARCHAR(32) NOT NULL,
      CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
    )`);
    for (const { version, sql } of statements) {
      db.exec(sql);
      db.run('DELETE FROM alembic_version');
      db.run('INSERT INTO alembic_version (version_num) VALUES (?)', [version]);
    }
  });

  return backup;
}
