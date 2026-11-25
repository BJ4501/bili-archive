import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../src/infrastructure/database/database.js';
import { migrate } from '../../src/infrastructure/database/migrations.js';
import { CatalogRepository } from '../../src/modules/library/catalog-repository.js';
import { parseJson, stringifyJson, type JsonObject } from '../../src/shared/json.js';
import { fixtureJson, fixtureText, temporaryDirectory } from '../support/fixtures.js';

const samples = await fixtureJson<Record<string, JsonObject>>('api.json');
const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
async function catalog() {
  const root = await temporaryDirectory(),
    db = new Database(join(root, 'app.db'));
  databases.push(db);
  db.exec(await fixtureText('schema.sql'));
  db.exec(await fixtureText('data.sql'));
  // 应用启动时总会先升级旧库，读模型按最新结构查询。
  await migrate(db, join(root, 'backups'));
  return new CatalogRepository(db);
}
const wire = (value: unknown) => parseJson(stringifyJson(value));
describe('legacy video library responses', () => {
  it.each(['', '兼容测试', '旧'])('matches the original filtered catalog for %s', async (q) => {
    const repository = await catalog();
    expect(wire(repository.list({ q }))).toEqual(samples[`/api/videos${q ? `?q=${q}` : ''}`]);
  });
  it('keeps the original detail fields, timestamp precision and large IDs', async () => {
    const repository = await catalog(),
      bvid = 'BV1ASnE65EWM';
    const detail = repository.detail(bvid);
    expect(wire(detail)).toEqual(samples[`/api/videos/${bvid}`]);
    expect(wire({ aid: detail!.aid, bvid, items: repository.stats(9007199254740993n) })).toEqual(
      samples[`/api/videos/${bvid}/stats/series`],
    );
  });
});
