import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../src/infrastructure/database/database.js';
import { migrate, revisions } from '../../src/infrastructure/database/migrations.js';
import { fixtureText, temporaryDirectory } from '../support/fixtures.js';

const databases: Database[] = [];
function open(path: string): Database {
  const db = new Database(path);
  databases.push(db);
  return db;
}
afterEach(() => databases.splice(0).forEach((db) => db.close()));

function schema(db: Database) {
  return db
    .all<{ type: string; name: string; sql: string }>(
      "SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => ({ ...row, sql: row.sql.replace(/\s+/g, ' ').trim() }));
}

describe('SQLite migration and persisted data compatibility', () => {
  it('creates the same schema as the existing Python application', async () => {
    const root = await temporaryDirectory();
    const current = open(join(root, 'new.db'));
    expect(await migrate(current, join(root, 'backups'))).toBeNull();
    const legacy = open(join(root, 'legacy.db'));
    legacy.exec(await fixtureText('schema.sql'));
    // 订阅表和收藏夹起始时间列是 Node 版新增的结构，其余部分仍须与旧库一致。
    const normalized = schema(current)
      .filter((row) => !row.name.includes('subscription'))
      .map((row) =>
        row.name === 'favorite_folder'
          ? { ...row, sql: row.sql.replace(', since DATETIME, synced_since DATETIME', '') }
          : row,
      );
    expect(normalized).toEqual(schema(legacy));
    expect(current.get<{ version_num: string }>('SELECT version_num FROM alembic_version')?.version_num).toBe('0014');
    expect(current.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal');
    expect(current.get<{ foreign_keys: bigint }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1n);
  });

  it('reads old rows, JSON, blobs and FTS without rebuilding the database', async () => {
    const root = await temporaryDirectory();
    const db = open(join(root, 'app.db'));
    db.exec(await fixtureText('schema.sql'));
    db.exec(await fixtureText('data.sql'));
    expect(await migrate(db, join(root, 'backups'))).not.toBeNull();
    expect(db.get<{ dmid: bigint }>('SELECT dmid FROM danmaku')?.dmid).toBe(9007199254740996n);
    expect(db.get<{ updated_at: string }>('SELECT updated_at FROM account')?.updated_at).toBe(
      '2026-10-21 01:02:03.456789',
    );
    expect(db.get<{ cookie_enc: Buffer }>('SELECT cookie_enc FROM account')?.cookie_enc).toBeInstanceOf(Buffer);
    expect(db.get<{ rowid: bigint }>('SELECT rowid FROM video_fts(?)', ['"兼容测试"'])?.rowid).toBe(9007199254740993n);
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
    expect(db.get<{ payload_json: string }>('SELECT payload_json FROM job')?.payload_json).toContain(
      '9007199254740994',
    );
  });

  it.each(revisions)('upgrades revision %s with a consistent backup', async (revision) => {
    const root = await temporaryDirectory();
    const db = open(join(root, 'app.db'));
    db.exec('CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)');
    for (const version of revisions) {
      db.exec(await readFile(new URL(`../../migrations/${version}.sql`, import.meta.url), 'utf8'));
      if (version === revision) break;
    }
    db.run('INSERT INTO alembic_version VALUES (?)', [revision]);
    db.run('INSERT INTO bili_user (mid, uname, updated_at) VALUES (?, ?, ?)', [
      9007199254740993n,
      '旧用户',
      '2026-10-21 01:02:03.456789',
    ]);
    const backup = await migrate(db, join(root, 'backups'));
    expect(db.get<{ version_num: string }>('SELECT version_num FROM alembic_version')?.version_num).toBe('0014');
    expect(db.get<{ mid: bigint }>('SELECT mid FROM bili_user')?.mid).toBe(9007199254740993n);
    if (revision === '0014') {
      expect(backup).toBeNull();
    } else {
      expect(backup).not.toBeNull();
      const copy = open(backup!);
      expect(copy.get<{ version_num: string }>('SELECT version_num FROM alembic_version')?.version_num).toBe(revision);
      expect(copy.get<{ mid: bigint }>('SELECT mid FROM bili_user')?.mid).toBe(9007199254740993n);
    }
  });

  it('refuses unknown revisions without resetting existing tables', async () => {
    const root = await temporaryDirectory();
    const db = open(join(root, 'app.db'));
    db.exec("CREATE TABLE alembic_version (version_num TEXT); INSERT INTO alembic_version VALUES ('9999')");
    await expect(migrate(db, join(root, 'backups'))).rejects.toThrow('unsupported');
    expect(db.get<{ version_num: string }>('SELECT version_num FROM alembic_version')?.version_num).toBe('9999');
  });

  it('rolls back every pending revision when a later migration fails', async () => {
    const root = await temporaryDirectory();
    const db = open(join(root, 'app.db'));
    for (const version of revisions.slice(0, 3)) {
      db.exec(await readFile(new URL(`../../migrations/${version}.sql`, import.meta.url), 'utf8'));
    }
    db.exec("CREATE TABLE alembic_version (version_num TEXT); INSERT INTO alembic_version VALUES ('0003')");
    db.exec('CREATE TABLE video_fts (incompatible TEXT)');
    await expect(migrate(db, join(root, 'backups'))).rejects.toThrow('already exists');
    expect(db.get<{ version_num: string }>('SELECT version_num FROM alembic_version')?.version_num).toBe('0003');
    const columns = db.all<{ name: string }>('PRAGMA table_info(video)').map((row) => row.name);
    expect(columns).not.toContain('incomplete_reason');
    expect(columns).not.toContain('comment_partial');
  });

  it('rolls back failed writes and enforces the active-job unique index', async () => {
    const root = await temporaryDirectory();
    const db = open(join(root, 'app.db'));
    db.exec(await fixtureText('schema.sql'));
    db.exec(await fixtureText('data.sql'));
    expect(() =>
      db.write(() => {
        db.run("UPDATE job SET status = 'succeeded' WHERE id = 23");
        db.run("UPDATE account SET ua = 'changed'");
        throw new Error('failed unit of work');
      }),
    ).toThrow('failed unit of work');
    expect(db.get<{ status: string }>('SELECT status FROM job WHERE id = 23')?.status).toBe('running');
    expect(db.get<{ ua: string }>('SELECT ua FROM account')?.ua).toBe('synthetic-legacy-UA');
    expect(() =>
      db.run(
        "INSERT INTO job (type,target,dedup_key,priority,payload_json,status,attempts,next_run_at,created_at) SELECT type,target,dedup_key,priority,payload_json,'queued',0,next_run_at,created_at FROM job WHERE id=23",
      ),
    ).toThrow('UNIQUE');
  });
});
