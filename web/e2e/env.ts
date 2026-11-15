import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const E2E_PORT = Number(process.env.E2E_PORT ?? 18686);
// 临时目录写回环境变量，让测试配置与子进程共用同一套隔离数据。
export const E2E_DIR = (process.env.E2E_DIR ??= mkdtempSync(join(tmpdir(), 'bili-archive-e2e-')));
export const CONFIG_DIR = join(E2E_DIR, 'config');
export const DATA_DIR = join(E2E_DIR, 'data');

/** 隔离后端生成的测试账号与数据标识，不读取真实归档中的凭证。 */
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

/** 等测试后端完成初始化再读取；加载 Playwright 配置时种子文件尚未生成。 */
export function seedInfo(): SeedInfo {
  cached ??= JSON.parse(readFileSync(join(CONFIG_DIR, 'seed.json'), 'utf-8')) as SeedInfo;
  return cached;
}
