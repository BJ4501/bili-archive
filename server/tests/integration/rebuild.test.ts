import { execFile } from 'node:child_process';
import { readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { createRebuilder } from '../../src/app/rebuild.js';
import { Database } from '../../src/infrastructure/database/database.js';
import { migrate } from '../../src/infrastructure/database/migrations.js';
import { Storage } from '../../src/infrastructure/storage/storage.js';
import { parseJson, stringifyJson, type JsonObject } from '../../src/shared/json.js';
import { dbTime, systemClock } from '../../src/shared/time.js';
import { copyLegacyArchives, fixtureJson, temporaryDirectory } from '../support/fixtures.js';

const run = promisify(execFile);
const golden = await fixtureJson<{
  now: string;
  report: JsonObject;
  columns: Record<string, string[]>;
  tables: Record<string, JsonObject[]>;
}>('rebuild.json');
const bvid = 'BV1ASnE65EWM',
  aid = 117465275176769n,
  oldTime = '2026-10-01T00:00:00Z';
describe('offline archive reconstruction', () => {
  const databases: Database[] = [];
  afterEach(() => {
    for (const db of databases.splice(0)) db.close();
  });
  async function setup() {
    const root = await temporaryDirectory(),
      db = new Database(join(root, 'app.db')),
      storage = new Storage(join(root, 'data'));
    databases.push(db);
    await migrate(db, join(root, 'backups'));
    await copyLegacyArchives(storage);
    const rebuilder = createRebuilder(db, storage, pino({ enabled: false }), { ...systemClock, now: () => golden.now });
    return { root, db, storage, rebuilder };
  }
  it('matches the Python reconstruction report and persisted fields, then replays idempotently', async () => {
    const { db, rebuilder } = await setup(),
      report = rebuilder.run();
    expect(report, report.errors.join('\n')).toEqual(golden.report);
    for (const [table, columns] of Object.entries(golden.columns)) {
      const rows = db
        .all(`SELECT ${columns.map((name) => `"${name}"`).join(',')} FROM "${table}" ORDER BY 1,2`)
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              key.endsWith('_json') && typeof value === 'string' ? parseJson(value) : value,
            ]),
          ),
        );
      expect(parseJson(stringifyJson(rows)), table).toEqual(golden.tables[table]);
    }
    expect(rebuilder.run([bvid])).toMatchObject({
      videos: 1,
      revisions: 0,
      pages: 0,
      tracks: 0,
      danmaku_new: 0,
      comments_new: 0,
      errors: [],
    });
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  });
  it('rolls back a whole video when its later comment archive is corrupt', async () => {
    const { db, storage, rebuilder } = await setup();
    await storage.writeBytes(storage.commentsPath(bvid, golden.now), 'invalid compressed data');
    const report = rebuilder.run();
    expect(report.errors).toHaveLength(1);
    expect(report).toMatchObject({ videos: 0, revisions: 0, pages: 0, tracks: 0 });
    for (const table of ['video', 'video_revision', 'page', 'media_track', 'danmaku', 'comment'])
      expect(db.get(`SELECT count(*) AS count FROM ${table}`)!.count, table).toBe(0n);
  });
  it('keeps excluded videos out of the index and never downgrades an existing complete archive', async () => {
    const { db, rebuilder } = await setup();
    db.run('INSERT INTO sync_exclusion(aid,bvid,created_at) VALUES(?,?,?)', [aid, bvid, dbTime(golden.now)]);
    expect(rebuilder.run()).toMatchObject({ videos: 0, excluded: [bvid], errors: [] });
    expect(db.get('SELECT 1 FROM video')).toBeUndefined();
    db.run('DELETE FROM sync_exclusion WHERE aid=?', [aid]);
    expect(rebuilder.run().errors).toEqual([]);
    db.run("UPDATE video SET remote_status='deleted',archive_status='complete' WHERE aid=?", [aid]);
    expect(rebuilder.run().errors).toEqual([]);
    expect(db.get('SELECT remote_status,archive_status FROM video WHERE aid=?', [aid])).toMatchObject({
      remote_status: 'deleted',
      archive_status: 'complete',
    });
  });
  it('indexes new large-ID, monthly protobuf and full/nested comment archives without rewriting their bytes', async () => {
    const { db, storage, rebuilder } = await setup(),
      video = 'BV17x411w7KC',
      large = 9007199254740993n,
      cid = large + 1n;
    const data = {
      aid: large,
      bvid: video,
      title: '新归档',
      owner: { mid: large + 2n, name: '作者' },
      duration: 4,
      pages: [{ cid, page: 1, part: '分 P', duration: 4 }],
    };
    await storage.writeJson(storage.revisionPath(video, golden.now), {
      captured_at: golden.now,
      source: 'view',
      data,
      tags: [],
    });
    const { segment } = await fixtureJson<{ segment: string }>('archives.json');
    const path = storage.danmakuHistoryMonthPath(video, cid, golden.now, '2026-10');
    await storage.appendZstd(path, Buffer.from(segment, 'base64'));
    const reply = (id: bigint) => ({
      rpid: id,
      oid: large,
      mid: large + 2n,
      content: { message: '完整评论' },
      member: { mid: large + 2n, uname: '作者' },
    });
    await storage.appendZstd(
      storage.commentsPath(video, golden.now),
      Buffer.from(
        stringifyJson({
          limit: null,
          capped: true,
          partial: false,
          pages: [{ cursor: { all_count: 1 }, replies: [reply(large + 20n)] }],
          nested: [{ page: { replies: [{ ...reply(large + 21n), root: large + 20n, parent: large + 20n }] } }],
        }),
      ),
    );
    const original = await readFile(path);
    expect(rebuilder.run([video])).toMatchObject({ videos: 1, danmaku_new: 1, comments_new: 2, errors: [] });
    expect(db.get('SELECT aid,comment_full_capped,comment_total FROM video WHERE bvid=?', [video])).toMatchObject({
      aid: large,
      comment_full_capped: 1n,
      comment_total: 1n,
    });
    expect(db.get('SELECT cid FROM danmaku')!.cid).toBe(cid);
    expect(await readFile(path)).toEqual(original);
  });
  it('rejects a track symlink escaping DATA_DIR instead of indexing arbitrary files', async () => {
    const { db, storage, rebuilder, root } = await setup(),
      outside = join(root, 'outside.bin');
    await storage.writeBytes(outside, 'not an archive');
    const folder = storage.mediaDir(bvid, 1, 1001n),
      document = parseJson(await readFile(join(folder, 'tracks.json'), 'utf8')) as JsonObject;
    await symlink(outside, join(folder, 'escape.m4s'));
    document.tracks = [{ file: 'escape.m4s', kind: 'video', description: { id: 80, codecid: 7 } }];
    await storage.writeJson(storage.tracksJsonPath(bvid, 1, 1001n), document);
    expect(rebuilder.run().errors[0]).toContain('path escapes archive');
    expect(db.get('SELECT 1 FROM video')).toBeUndefined();
    expect(await readFile(outside, 'utf8')).toBe('not an archive');
  });
  it('accepts legacy naive UTC track timestamps', async () => {
    const { db, storage, rebuilder } = await setup(),
      path = storage.tracksJsonPath(bvid, 1, 1001n);
    const value = parseJson(await readFile(path, 'utf8')) as JsonObject;
    (value.tracks as JsonObject[])[0]!.captured_at = '2026-10-01T00:00:00';
    await storage.writeJson(path, value);
    expect(rebuilder.run().errors).toEqual([]);
    expect(db.get('SELECT created_at FROM media_track WHERE cid=1001')!.created_at).toBe(dbTime(oldTime));
  });
  it('runs the rebuild CLI without an administrator password or HTTP listener', async () => {
    const root = await temporaryDirectory(),
      storage = new Storage(join(root, 'data'));
    await copyLegacyArchives(storage);
    const env = {
      ...process.env,
      APP_SECRET_KEY: 'synthetic-cli-key-not-a-real-secret',
      ADMIN_PASSWORD: '',
      CONFIG_DIR: root,
      DATA_DIR: storage.root,
    };
    const result = await run(process.execPath, ['--import', 'tsx', 'src/main.ts', 'rebuild-index', bvid], {
      env,
      timeout: 20000,
    });
    expect(parseJson(result.stdout)).toMatchObject({ videos: 1, errors: [] });
    const db = new Database(join(root, 'app.db'));
    databases.push(db);
    expect(db.get("SELECT 1 FROM setting WHERE key='admin.password_hash'")).toBeUndefined();
    expect(
      (
        await run(process.execPath, ['--import', 'tsx', 'src/main.ts', '--help'], {
          env: { ...env, APP_SECRET_KEY: '' },
        })
      ).stdout,
    ).toContain('Stop the server first');
  });
});
