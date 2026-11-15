import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { parseJson } from '../../src/shared/json.js';
import type { Storage } from '../../src/infrastructure/storage/storage.js';

const temporary: string[] = [];

/** 分配隔离目录，afterEach 只清理本工具登记的临时路径。 */
export async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'bili-archive-node-test-'));
  temporary.push(path);
  return path;
}

/** 只读冻结的旧版兼容样本，测试准备不回写样本文件。 */
export function fixtureText(name: string): Promise<string> {
  return readFile(new URL(`../fixtures/legacy/${name}`, import.meta.url), 'utf8');
}

/** 使用保真 JSON 解析；T 只提供静态类型，样本形状仍由具体测试断言。 */
export async function fixtureJson<T>(name: string): Promise<T> {
  return parseJson(await fixtureText(name)) as T;
}

/** 将样本中的 Base64 文件写入隔离归档，路径仍经过 Storage 根目录校验。 */
export async function copyLegacyArchives(storage: Storage): Promise<void> {
  const { files } = await fixtureJson<{ files: Record<string, string> }>('archives.json');
  for (const [path, content] of Object.entries(files))
    await storage.writeBytes(storage.resolve(path), Buffer.from(content, 'base64'));
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
