import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FastifyReply } from 'fastify';
import type { HttpApp } from '../infrastructure/http/schema.js';
import { DomainError } from '../shared/errors.js';

const RESERVED = new Set([
  'api',
  'media',
  'metrics',
  'compat',
  'userscript',
  'assets',
  'docs',
  'redoc',
  'openapi.json',
]);

/** 先解码再排除保留前缀，避免编码后的 API 路径被误当作前端路由。 */
export function isSpaPath(path: string): boolean {
  return !RESERVED.has(decodeURIComponent(path).replace(/^\/+/, '').split('/', 1)[0]!);
}

async function containedFile(root: string, name: string): Promise<string | null> {
  try {
    const [base, file] = await Promise.all([realpath(root), realpath(resolve(root, name.replace(/^\/+/, '')))]),
      child = relative(base, file);
    // 文件符号链接也必须留在资源根目录内，不能通过 public 或 assets 读取外部文件。
    if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) return null;
    return (await stat(file)).isFile() ? file : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

function send(reply: FastifyReply, file: string, cache?: string): FastifyReply {
  if (cache) reply.header('Cache-Control', cache);
  return reply.code(200).sendFile(basename(file), dirname(file), { cacheControl: false });
}

/** 保留静态资源缓存与历史路由；SPA 回退由 HTTP 未命中处理器调用，不覆盖 API 的 404/405。 */
export function registerWeb(
  app: HttpApp,
  root: string | null,
): ((path: string, reply: FastifyReply) => Promise<unknown>) | undefined {
  if (root === null) return;

  const directory = root;
  const index = async (reply: FastifyReply) => {
    const file = await containedFile(directory, 'index.html');
    if (!file) throw new DomainError('not_found', 'web ui not built');
    return send(reply, file, 'no-cache');
  };

  // 构建资源长期缓存，入口 HTML 重新校验，确保部署后能加载新资源地址。
  app.route<{ Params: { '*': string } }>({
    method: ['GET', 'HEAD'],
    url: '/assets/*',
    schema: { hide: true },
    handler: async (request, reply) => {
      const file = await containedFile(join(directory, 'assets'), request.params['*']);
      if (!file) throw new DomainError('not_found', 'asset not found');
      return send(reply, file, 'public, max-age=31536000, immutable');
    },
  });

  app.route({
    method: ['GET', 'HEAD'],
    url: '/watch/:bvid',
    schema: { hide: true },
    handler: (_request, reply) => index(reply),
  });

  return async (url, reply) => {
    const path = decodeURIComponent(url).replace(/^\/+|\/+$/g, ''),
      file = path.includes('/') ? null : await containedFile(directory, path);
    return file ? send(reply, file) : index(reply);
  };
}
