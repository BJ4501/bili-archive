import { expect, openLoggedIn, test } from './fixtures';

test('draft confirmation respects Escape and returns focus', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/subscriptions');
  const add = page.getByRole('button', { name: '添加订阅' });
  await add.click();
  const input = page.getByLabel('UID 或链接');
  await input.fill('555123');
  await page.keyboard.press('Escape');
  const keep = page.getByRole('button', { name: '继续编辑' });
  await expect(keep).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('discard.png'), animations: 'disabled' });
  await keep.click();
  await expect(input).toHaveValue('555123');
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '放弃未保存的修改？' }).getByRole('button', { name: '放弃修改' }).click();
  await expect(add).toBeFocused();
});

test('cancel failure keeps dialog and manual copy is available', async ({ page, seed }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await openLoggedIn(page, seed.password, '/admin/jobs');
  await page.route('**/api/jobs/*/cancel', (route) =>
    route.fulfill({ status: 503, json: { detail: '服务暂时不可用，请稍后重试' } }),
  );
  const table = page.getByRole('table', { name: '任务列表' });
  await table.getByRole('button', { name: '取消' }).first().click();
  await expect(page.getByRole('button', { name: '保留任务' })).toBeFocused();
  await page.getByRole('button', { name: '确认取消任务' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('服务暂时不可用');
  await page.screenshot({ path: test.info().outputPath('failure.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await table.getByRole('row').filter({ hasText: seed.videos.pending }).first().getByRole('button').first().click();
  const copy = page.getByRole('dialog').getByRole('button', { name: /复制/ }).first();
  await expect(copy).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('drawer.png'), animations: 'disabled' });
  await copy.click();
  await expect(page.getByLabel('待复制内容')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(copy).toBeFocused();
});
test('retry loading, failed logout, expired session and return', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/jobs');
  await expect(page.getByRole('table', { name: '任务列表' })).toBeVisible();
  await page.route(
    '**/api/subscriptions',
    (route) => route.fulfill({ status: 503, json: { detail: '服务暂时不可用' } }),
    { times: 1 },
  );
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('link', { name: '订阅' }).click();
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('button', { name: '添加订阅' })).toBeEnabled();
  await page.route('**/api/auth/logout', (route) => route.abort());
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('当前会话可能仍然有效');
  await page.getByRole('button', { name: '留在当前页' }).click();
  await page.route('**/api/sync-exclusions*', (route) => route.fulfill({ status: 401, json: {} }), { times: 1 });
  await nav.getByRole('link', { name: '不再同步' }).click();
  await expect(page.getByText(/登录已失效/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('expired.png'), animations: 'disabled' });
  await page.getByLabel('管理员密码').fill(seed.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL('/admin/exclusions');
});

test('settings route change protects draft and out-of-range pages recover', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/settings');
  await page.getByRole('navigation', { name: '设置分组' }).getByRole('button', { name: '同步与刷新' }).click();
  const input = page.getByLabel('收藏夹轮询间隔', { exact: true });
  await input.fill('42');
  const logs = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '日志' });
  await logs.click();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(input).toHaveValue('42');
  await logs.click();
  await page.getByRole('dialog', { name: '放弃未保存的修改？' }).getByRole('button', { name: '放弃修改' }).click();
  await expect(page).toHaveURL('/admin/logs');
  await page.goto('/admin/jobs?page=999');
  await expect(page).toHaveURL('/admin/jobs');
  await expect(page.getByRole('table', { name: '任务列表' })).toBeVisible();
});
