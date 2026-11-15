import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { parseJson } from '../../src/shared/json.js';
import type { Storage } from '../../src/infrastructure/storage/storage.js';

const temporary: string[] = [];

export async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'bili-archive-node-test-'));
  temporary.push(path);
  return path;
}

export function fixtureText(name: string): Promise<string> {
  return readFile(new URL(`../fixtures/legacy/${name}`, import.meta.url), 'utf8');
}

export async function fixtureJson<T>(name: string): Promise<T> {
  return parseJson(await fixtureText(name)) as T;
}

export async function copyLegacyArchives(storage: Storage): Promise<void> {
  const { files } = await fixtureJson<{ files: Record<string, string> }>('archives.json');
  for (const [path, content] of Object.entries(files))
    await storage.writeBytes(storage.resolve(path), Buffer.from(content, 'base64'));
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
