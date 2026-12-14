import { test as base, expect, type Page } from '@playwright/test';
import { seedInfo, type SeedInfo } from './env';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

declare global {
  interface Window {
    __xss?: unknown;
  }
}

interface Fixtures {
  externalRequests: string[];
  xssGuard: void;
  seed: SeedInfo;
}

/** 默认拦截并报告外站请求，测试结束后检查种子数据中的 XSS 执行标记。 */
export const test = base.extend<Fixtures>({
  externalRequests: [
    async ({ context }, use) => {
      const blocked: string[] = [];
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (LOCAL_HOSTS.has(url.hostname)) return route.continue();
        blocked.push(url.href);
        return route.abort('blockedbyclient');
      });

      await use(blocked);
      // 阻断之外还必须断言，不能让意外外网访问被静默忽略。
      expect(blocked, 'requests to non-local hosts').toEqual([]);
    },
    { auto: true },
  ],
  xssGuard: [
    async ({ page }, use) => {
      await use();

      if (!page.isClosed()) {
        expect(await page.evaluate(() => window.__xss), 'injected UGC executed').toBeUndefined();
      }
    },
    { auto: true },
  ],
  seed: async ({}, use) => {
    await use(seedInfo());
  },
});

export { expect };

/** 只提交登录表单，跳转目的地由调用方按各自场景断言。 */
export async function loginAs(page: Page, password: string): Promise<void> {
  await page.getByLabel('管理员密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
}

/** 同时核对登录路由和回跳目标，防止只检查登录页而漏掉原地址丢失。 */
export async function expectLoginRedirect(page: Page, next: string): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === '/login' && url.searchParams.get('next') === next);
}

/** 要求未登录的上下文，验证受保护地址先拦截、登录后再回跳的完整流程。 */
export async function openLoggedIn(page: Page, password: string, path: string): Promise<void> {
  await page.goto(path);
  await expect(page).toHaveURL(/\/login/);

  await loginAs(page, password);
  await expect(page).toHaveURL(path);
}

// 兼容性用例固定走 AVC 回退路径，避免本机硬件解码能力改变可选轨道。
export async function disableHevc(page: Page) {
  await page.addInitScript(() => {
    const supported = MediaSource.isTypeSupported.bind(MediaSource);
    MediaSource.isTypeSupported = (type) => !/(hvc1|hev1)/i.test(type) && supported(type);
  });
}
