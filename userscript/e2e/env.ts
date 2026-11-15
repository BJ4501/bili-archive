import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const E2E_PORT = Number(process.env.US_E2E_PORT ?? 18687)
export const E2E_DIR = (process.env.US_E2E_DIR ??= mkdtempSync(join(tmpdir(), 'bili-archive-us-e2e-')))
export const CONFIG_DIR = join(E2E_DIR, 'config')
export const DATA_DIR = join(E2E_DIR, 'data')
export const NAS = `http://127.0.0.1:${E2E_PORT}`
export const USERSCRIPT = join(ROOT, 'dist', 'bili-archive.user.js')

export interface SeedInfo {
  password: string
  token: string
  revoked_token: string
  read_only_token: string
  xss: string
  videos: Record<'main' | 'deleted' | 'invisible' | 'pending' | 'disposable', string>
  cids: Record<'main_p1' | 'main_p1_old' | 'main_p2' | 'deleted', string>
  aids: { main: string }
  unarchived: { bvid: string; aid: string; cid: string }
  reply_root: string
  long_seconds: number
}

let cached: SeedInfo | null = null

export function seedInfo(): SeedInfo {
  cached ??= JSON.parse(readFileSync(join(CONFIG_DIR, 'seed.json'), 'utf-8')) as SeedInfo
  return cached
}
