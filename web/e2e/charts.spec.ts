import { expect, openLoggedIn, test } from './fixtures';

test('watch page draws the stat curve with a gap for a missing count', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  await page.getByRole('button', { name: '数据趋势' }).click();
  const panel = page.getByRole('region', { name: '统计曲线' });
  await expect(panel.getByRole('img', { name: '播放（12 次采样）' })).toBeVisible();
  await expect(panel.locator('path.line-chart-line')).toHaveCount(1);

  await panel.getByRole('button', { name: '点赞' }).click();
  await expect(panel.getByRole('img', { name: '点赞（12 次采样）' })).toBeVisible();
  await expect(panel.locator('path.line-chart-line')).toHaveCount(2);

  const svg = panel.getByRole('img');
  const box = (await svg.boundingBox())!;
  await svg.hover({ position: { x: box.width - 14, y: box.height / 2 } });
  await expect(panel.getByRole('status')).toContainText('点赞 88');

  await panel.getByRole('button', { name: '查看数据表' }).click();
  const table = panel.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(11);
  await expect(table.getByRole('cell', { name: '—' })).toHaveCount(1);
  await page.screenshot({ path: 'test-results/charts-watch.png', fullPage: true });
});

test('stats page shows trend charts beside the instant panels', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/stats');
  const trends = page.getByRole('region', { name: '趋势' });
  await expect(trends.getByRole('img', { name: '视频' })).toBeVisible();
  const queue = trends.getByRole('figure', { name: '队列（排队 + 运行中）' });
  await expect(queue.locator('.line-chart-key')).toHaveText([
    'P0 抢救',
    'P1 下载',
    'P2 首次抓取',
    'P3 周期刷新',
    'P4 回填',
  ]);

  await trends.getByLabel('库规模', { exact: true }).selectOption('disk_free_bytes');
  await expect(trends.getByRole('img', { name: '磁盘剩余' })).toBeVisible();
  await expect(trends.getByRole('figure', { name: '磁盘剩余' })).toContainText('GB');

  const endpoint = trends.getByRole('figure', { name: '接口成功率' });
  await expect(trends.getByRole('combobox', { name: '接口', exact: true })).toHaveValue(
    'api.bilibili.com/x/web-interface/view',
  );
  await expect(endpoint.locator('path.line-chart-line')).toHaveCount(2);
  await expect(trends).toContainText('服务重启后曲线会出现断点');
  await expect(page.getByRole('table', { name: '队列长度' })).toBeVisible();
  await page.screenshot({ path: 'test-results/charts-stats.png', fullPage: true });
});
