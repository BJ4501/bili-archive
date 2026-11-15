import { Type } from 'typebox';
import type { HttpApp } from '../../infrastructure/http/schema.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import type { CommentsService } from './service.js';

/** 只分页读取本地归档评论，不在浏览请求中触发远端抓取。 */
export function registerCommentRoutes(app: HttpApp, comments: CommentsService, auth: AuthService): void {
  app.get(
    '/api/videos/:bvid/comments',
    {
      onRequest: requireAdmin(auth),
      schema: {
        params: Type.Object({ bvid: Type.String() }),
        querystring: Type.Object({
          sort: Type.Optional(Type.Union([Type.Literal('hot'), Type.Literal('time')], { default: 'hot' })),
          cursor: Type.Optional(Type.String()),
        }),
      },
    },
    (request) => comments.list(request.params.bvid, request.query.sort, request.query.cursor),
  );
}
