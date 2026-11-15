import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const E2E_PORT = Number(process.env.E2E_PORT ?? 18686);
export const E2E_DIR = (process.env.E2E_DIR ??= mkdtempSync(join(tmpdir(), 'bili-archive-e2e-')));
export const CONFIG_DIR = join(E2E_DIR, 'config');
export const DATA_DIR = join(E2E_DIR, 'data');

export interface SeedInfo {
  password: string;
  token: string;
  revoked_token: string;
  xss: string;
  videos: Record<'main' | 'deleted' | 'invisible' | 'pending' | 'disposable', string>;
  cids: Record<'main_p1' | 'main_p1_old' | 'main_p2' | 'deleted', string>;
  long_seconds: number;
  search_dm_seconds: number;
}

let cached: SeedInfo | null = null;

export function seedInfo(): SeedInfo {
  cached ??= JSON.parse(readFileSync(join(CONFIG_DIR, 'seed.json'), 'utf-8')) as SeedInfo;
  return cached;
}
