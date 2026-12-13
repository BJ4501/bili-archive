import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';

const VIEWPORT = { width: 1440, height: 900 };

interface Args {
  baseURL: string;
  password: string;
  outDir: string;
  bvid: string | undefined;
  m3: boolean;
}

function parseArgs(argv: string[]): Args {
  const m3 = argv.includes('--m3');
  const [baseURL, password, outDir, bvid] = argv.filter((a) => a !== '--m3');
  if (!baseURL || !password || !outDir) {
    console.error('usage: tsx e2e/screenshots.ts [--m3] <base-url> <admin-password> <out-dir> [bvid]');
    process.exit(2);
  }

  return { baseURL: baseURL.replace(/\/+$/, ''), password, outDir: resolve(outDir), bvid, m3 };
}

async function login(page: Page, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('管理员密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/');
}

async function shootLibrary(page: Page, file: string): Promise<string> {
  const titles = page.locator('a.video-title');
  await expect(titles.first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: file });

  const href = await titles.first().getAttribute('href');
  return href ?? '';
}

async function shootWatch(page: Page, path: string, file: string): Promise<void> {
  await page.goto(path);
  await page.getByRole('button', { name: '播放' }).click();
  await expect(page.locator('.danmaku-area .dm').nth(2)).toBeVisible({ timeout: 15_000 });
  // 留出弹幕从右侧进入画面的时间，截图展示实际播放状态而非刚生成的边缘条目。
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: file });
}

async function shootStats(page: Page, file: string): Promise<void> {
  await page.goto('/admin/stats');
  await expect(page.getByRole('heading', { name: '统计' })).toBeVisible();
  await expect(page.getByTestId('circuit-state')).not.toBeEmpty();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: file });
}

async function shootSearch(page: Page, file: string): Promise<void> {
  await page.goto(`/search?type=danmaku&q=${encodeURIComponent('彩虹桥')}`);
  await expect(page.getByRole('list', { name: '搜索结果' }).getByRole('listitem').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: file });
}

async function shootStatCurve(page: Page, path: string, file: string): Promise<void> {
  await page.goto(path);
  const panel = page.getByRole('region', { name: '统计曲线' });
  await expect(panel.locator('path.line-chart-line').first()).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await page.waitForLoadState('networkidle');
  await panel.screenshot({ path: file });
}

async function shootTrends(page: Page, file: string): Promise<void> {
  await page.goto('/admin/stats');
  const trends = page.getByRole('region', { name: '趋势' });
  await expect(trends.locator('path.line-chart-line').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await trends.screenshot({ path: file });
}

async function shootBackfillJobs(page: Page, file: string): Promise<void> {
  await page.goto('/admin/jobs');
  await page.getByLabel('优先级', { exact: true }).selectOption('4');
  const rows = page.getByRole('table', { name: '任务列表' }).locator('tbody tr');
  await expect(rows.filter({ hasText: '完整评论抓取' })).toHaveCount(1);
  await expect(rows.filter({ hasText: '历史弹幕回填' })).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: file });
}

async function shootM3(page: Page, outDir: string, bvid: string): Promise<void> {
  await shootSearch(page, join(outDir, 'search.png'));
  await shootStatCurve(page, `/watch/${bvid}`, join(outDir, 'watch-stat-curve.png'));
  await shootTrends(page, join(outDir, 'stats-trends.png'));
  await shootBackfillJobs(page, join(outDir, 'jobs-p4.png'));
}

async function main(): Promise<void> {
  const { baseURL, password, outDir, bvid, m3 } = parseArgs(process.argv.slice(2));
  mkdirSync(outDir, { recursive: true });
  const origin = new URL(baseURL).origin;
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({ baseURL, viewport: VIEWPORT, locale: 'zh-CN' });
    // 截图只允许访问指定站点的同源资源，避免归档页面意外加载外站内容。
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'),
    );

    const page = await context.newPage();
    await login(page, password);
    if (m3) {
      if (!bvid) throw new Error('--m3 needs a bvid with stat snapshots');
      await shootM3(page, outDir, bvid);
      console.log(`screenshots written to ${outDir}`);
      return;
    }

    const firstWatch = await shootLibrary(page, join(outDir, 'library.png'));
    await shootWatch(page, bvid ? `/watch/${bvid}` : firstWatch, join(outDir, 'watch.png'));
    await shootStats(page, join(outDir, 'admin-stats.png'));
    console.log(`screenshots written to ${outDir}`);
  } finally {
    await browser.close();
  }
}

await main();
