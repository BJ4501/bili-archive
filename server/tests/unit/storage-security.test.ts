import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Storage } from '../../src/infrastructure/storage/storage.js';
import { redact } from '../../src/infrastructure/logging/logger.js';
import { temporaryDirectory } from '../support/fixtures.js';

describe('archive path and credential boundaries', () => {
  it('rejects existing and dangling symlinks outside the archive root', async () => {
    const root = await temporaryDirectory(),
      outside = await temporaryDirectory(),
      storage = new Storage(root);
    await writeFile(join(outside, 'fixture.txt'), 'synthetic outside content');
    for (const name of ['fixture.txt', 'missing.txt']) {
      await symlink(join(outside, name), join(root, name));
      expect(() => storage.resolve(name)).toThrow('path escapes archive');
      expect(() => storage.relative(join(root, name))).toThrow('path escapes archive');
    }
  });
  it('supports a symlinked data root and paths for files not yet created', async () => {
    const parent = await temporaryDirectory(),
      root = join(parent, 'real'),
      alias = join(parent, 'alias');
    await mkdir(root);
    await symlink(root, alias);
    const storage = new Storage(alias),
      canonical = await realpath(root);
    expect(storage.resolve('new/file.json')).toBe(join(canonical, 'new/file.json'));
    expect(storage.relative(join(canonical, 'new/file.json'))).toBe('new/file.json');
  });
  it.each([
    ['Authorization: Bearer synthetic-bearer-token', 'synthetic-bearer-token'],
    ['"authorization":"Basic synthetic-basic-token"', 'synthetic-basic-token'],
  ])('redacts the complete authorization value in %s', (message, credential) => {
    expect(redact(message)).not.toContain(credential);
  });
});
