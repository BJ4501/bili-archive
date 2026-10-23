// Builds dist/bili-archive.user.js: metadata header (F-US-1) + sandbox bundle with the page
// hook bundle (which embeds the worker hook bundle) embedded as a string.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

export const BASE_URL_PLACEHOLDER = '__BA_BASE_URL__'
export const OUT_FILE = new URL('./dist/bili-archive.user.js', import.meta.url)
const TARGET = ['chrome100', 'firefox100']
const GRANTS = ['unsafeWindow', 'GM_xmlhttpRequest', 'GM_getValue', 'GM_setValue', 'GM_registerMenuCommand']

async function bundle(entry, extra = {}) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    target: TARGET,
    charset: 'utf8',
    legalComments: 'none',
    ...extra,
  })
  return result.outputFiles[0].text
}

async function loadRules() {
  const code = await bundle('src/shared/rules.ts', { format: 'esm', target: 'node20' })
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  return mod.RULES
}

export function header(version, matches) {
  const updateUrl = `${BASE_URL_PLACEHOLDER}/userscript/bili-archive.user.js`
  const entries = [
    ['name', 'Bili-Archive'],
    ['namespace', 'bili-archive'],
    ['version', version],
    ['description', '用 NAS 归档替换 B 站视频页的视频、弹幕、评论和字幕'],
    ...matches.map((m) => ['match', m]),
    ['run-at', 'document-start'],
    ['noframes', ''],
    ...GRANTS.map((g) => ['grant', g]),
    ['connect', '*'],
    ['updateURL', updateUrl],
    ['downloadURL', updateUrl],
  ]
  const lines = entries.map(([k, v]) => `// @${k.padEnd(12)} ${v}`.trimEnd())
  return ['// ==UserScript==', ...lines, '// ==/UserScript=='].join('\n')
}

async function main() {
  const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
  const rules = await loadRules()
  const worker = await bundle('src/worker/index.ts')
  const page = await bundle('src/page/index.ts', {
    globalName: '__baPage',
    define: { __VERSION__: JSON.stringify(pkg.version), __WORKER_SOURCE__: JSON.stringify(worker) },
  })
  const sandbox = await bundle('src/sandbox/index.ts', {
    define: { __VERSION__: JSON.stringify(pkg.version), __PAGE_SOURCE__: JSON.stringify(page) },
  })
  await mkdir(new URL('./dist/', import.meta.url), { recursive: true })
  await writeFile(OUT_FILE, `${header(pkg.version, rules.matches)}\n\n${sandbox}`)
  console.log(`built ${OUT_FILE.pathname} (${pkg.version}, rules ${rules.version})`)
}

await main()
