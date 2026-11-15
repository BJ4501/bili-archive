import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Storage, compress, decompress } from '../../src/infrastructure/storage/storage.js';
import { parseJson, stringifyJson } from '../../src/shared/json.js';
import { addSeconds, dbTime, fromDbTime, stamp } from '../../src/shared/time.js';
import { fixtureJson, temporaryDirectory } from '../support/fixtures.js';

const golden = await fixtureJson<{ json: string; zstd: string }>('archives.json');

describe('archive and persisted encoding compatibility', () => {
  it('decodes Python Zstandard frames and preserves large JSON numbers', async () => {
    const decoded = await decompress(Buffer.from(golden.zstd, 'base64'));
    expect(decoded.toString('utf8')).toBe(golden.json);
    const value = parseJson(golden.json);
    expect(value).toEqual({ id: 9007199254740996n, text: '旧归档😀', nullable: null });
    expect(stringifyJson(value)).toContain('"id":9007199254740996');
    expect((await decompress(await compress(decoded))).equals(decoded)).toBe(true);
  });

  it('retains UTC microseconds and rejects naive dates when writing', () => {
    const moment = '2026-10-21T01:02:03.456789+00:00';
    expect(dbTime(moment)).toBe('2026-10-21 01:02:03.456789');
    expect(fromDbTime(dbTime(moment))).toBe(moment);
    expect(stamp(moment)).toBe('20261021T010203456789Z');
    expect(dbTime('2026-10-21T09:02:03.456789+08:00')).toBe(dbTime(moment));
    expect(addSeconds(moment, 0.000001)).toBe('2026-10-21T01:02:03.456790+00:00');
    expect(addSeconds(moment, 1)).toBe('2026-10-21T01:02:04.456789+00:00');
    expect(addSeconds('1970-01-01T00:00:00Z', -0.000001)).toBe('1969-12-31T23:59:59.999999+00:00');
    expect(() => dbTime('2026-10-21T01:02:03')).toThrow();
    expect(() => dbTime('2026-02-30T01:02:03Z')).toThrow();
  });

  it('uses the legacy layout and does not overwrite append-only archives', async () => {
    const root = await temporaryDirectory();
    const storage = new Storage(root);
    const bvid = 'BV1ASnE65EWM';
    const cid = '9007199254740994';
    const moment = '2026-10-21T01:02:03.456789+00:00';
    const target = storage.danmakuSegPath(bvid, cid, moment, 2);
    expect(storage.relative(target)).toBe(`videos/WM/${bvid}/danmaku/${cid}/20261021T010203456789Z.seg2.pb.zst`);
    expect(storage.mediaDir(bvid, 1, cid)).toBe(join(root, 'videos', 'WM', bvid, 'media', `p0001_${cid}`));
    await storage.appendZstd(target, Buffer.from('first'));
    await expect(storage.appendZstd(target, Buffer.from('second'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect((await decompress(await readFile(target))).toString()).toBe('first');
    const jsonPath = storage.revisionPath(bvid, moment);
    await storage.writeJson(jsonPath, { id: 9007199254740996n });
    expect(parseJson(await readFile(jsonPath, 'utf8'))).toEqual({ id: 9007199254740996n });
    expect(() => storage.resolve('../outside')).toThrow();
  });
});
