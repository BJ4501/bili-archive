import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { SUBSCRIPTION_KINDS } from '../../src/integrations/bilibili/space.js';
import type { TrackKind } from '../../src/integrations/bilibili/streams.js';
import { JOB_STATUSES } from '../../src/jobs/types.js';
import type { AccountMode } from '../../src/modules/accounts/repository.js';
import { ARCHIVE_STATUSES, REMOTE_STATUSES } from '../../src/modules/library/types.js';

const source = (file: string) => readFile(new URL(`../../../web/src/api/${file}`, import.meta.url), 'utf8');
const literals = (value: string) => [...value.matchAll(/'([^']*)'/g)].map((match) => match[1]!);

// 联合声明终止于下一条顶层行或文件末尾，不能用多行模式的 $ 提前截断。
function alias(value: string, name: string): string[] {
  const match = new RegExp(`^export type ${name} =([\\s\\S]*?)(?=^\\S|(?![\\s\\S]))`, 'm').exec(value);
  if (!match) throw new Error(`missing exported type ${name}`);
  return literals(match[1]!);
}

describe('web and backend enum contracts', () => {
  const modes: Record<AccountMode, true> = { main: true, alt: true };
  const kinds: Record<TrackKind, true> = { video: true, audio: true };

  it.each([
    ['types.ts', 'RemoteStatus', REMOTE_STATUSES],
    ['types.ts', 'ArchiveStatus', ARCHIVE_STATUSES],
    ['types.ts', 'SubscriptionKind', SUBSCRIPTION_KINDS],
    ['admin.ts', 'JobStatus', JOB_STATUSES],
    ['admin.ts', 'AccountMode', Object.keys(modes)],
  ] as const)('keeps %s %s aligned', async (file, name, values) => {
    expect(alias(await source(file), name).sort()).toEqual([...values].sort());
  });

  it('keeps media track kinds aligned', async () => {
    const body = /^export interface MediaTrack \{([\s\S]*?)^\}/m.exec(await source('types.ts'))?.[1];
    const field = /^\s*kind: (.+)$/m.exec(body ?? '')?.[1];
    expect(literals(field ?? '').sort()).toEqual(Object.keys(kinds).sort());
  });

  it('reads multiline unions without including the next declaration', () => {
    const value = "export type A =\n  | 'x'\n  | 'y'\n\nexport type B = 'z'\n";
    expect([alias(value, 'A'), alias(value, 'B')]).toEqual([['x', 'y'], ['z']]);
  });
});
