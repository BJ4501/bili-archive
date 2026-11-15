import { Type } from 'typebox';
import type { HttpApp } from '../../infrastructure/http/schema.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import type { SearchService } from './service.js';

/** 管理端搜索归档内容，分页大小在 HTTP 边界限制，空关键词仍由业务层拒绝。 */
export function registerSearchRoutes(app: HttpApp, search: SearchService, auth: AuthService): void {
  app.get(
    '/api/search',
    {
      onRequest: requireAdmin(auth),
      schema: {
        querystring: Type.Object({
          q: Type.String(),
          type: Type.Union([Type.Literal('danmaku'), Type.Literal('comment')]),
          bvid: Type.Optional(Type.String()),
          page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
          page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })),
        }),
      },
    },
    (request) =>
      search.search({ ...request.query, page: request.query.page ?? 1, page_size: request.query.page_size ?? 20 }),
  );
}
