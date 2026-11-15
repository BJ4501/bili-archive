import { defineConfig } from 'vitest/config';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8686';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    target: ['chrome111', 'firefox128', 'safari16.4'],
    chunkSizeWarningLimit: 1000,
  },
  server: {
    // 开发请求保持与页面同源，让 API 和媒体请求复用会话 Cookie。
    proxy: {
      '/api': backend,
      '/media': backend,
    },
  },
  test: {
    // 单元测试覆盖纯逻辑和静态渲染，浏览器交互由 Playwright 用例验证。
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});
