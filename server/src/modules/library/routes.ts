import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import type { FoldersService } from './folders-service.js';
import type { LibraryService } from './service.js';
import type { SubscriptionsService } from './subscriptions-service.js';

/** 管理端视频、收藏夹与订阅接口；入参校验和 HTTP 状态留在传输层。 */
export function registerLibraryRoutes(
  app: HttpApp,
  library: LibraryService,
  folders: FoldersService,
  subscriptions: SubscriptionsService,
  auth: AuthService,
): void {
  const admin = requireAdmin(auth),
    optionalText = Type.Optional(Type.String());
  const bvid = Type.Object({ bvid: Type.String() });

  app.get(
    '/api/videos',
    {
      preHandler: admin,
      schema: {
        querystring: Type.Object({
          q: optionalText,
          folder: Type.Optional(int64()),
          subscription: Type.Optional(int64()),
          up: Type.Optional(int64()),
          remote_status: optionalText,
          archive_status: optionalText,
          qn: Type.Optional(Type.Integer()),
          codec: optionalText,
          dur_min: Type.Optional(Type.Integer({ minimum: 0 })),
          dur_max: Type.Optional(Type.Integer({ minimum: 0 })),
          fav_from: optionalText,
          fav_to: optionalText,
          sort: Type.Optional(
            Type.Union(
              ['fav_time', 'pubdate', 'view', 'duration'].map((value) => Type.Literal(value)),
              { default: 'fav_time' },
            ),
          ),
          order: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')], { default: 'desc' })),
          page: Type.Integer({ minimum: 1, default: 1 }),
          page_size: Type.Integer({ minimum: 1, maximum: 100, default: 30 }),
        }),
      },
    },
    (request) => library.list(request.query),
  );
  app.get('/api/videos/:bvid(^.+)', { preHandler: admin, schema: { params: bvid } }, (request) =>
    library.detail(request.params.bvid),
  );
  app.delete(
    '/api/videos/:bvid(^.+)',
    {
      preHandler: admin,
      schema: { params: bvid, querystring: Type.Object({ files: Type.Boolean({ default: false }) }) },
    },
    (request) => library.remove(request.params.bvid, request.query.files),
  );

  for (const [path, operation] of [
    ['download', 'download'],
    ['rescue', 'rescue'],
    ['danmaku/history', 'danmaku_history'],
    ['comments/full', 'comment_full'],
  ] as const)
    app.post(`/api/videos/:bvid(^.+)/${path}`, { preHandler: admin, schema: { params: bvid } }, (request, reply) => {
      reply.code(202);
      return library.manual(request.params.bvid, operation);
    });

  app.get(
    '/api/videos/:bvid(^.+)/stats/series',
    { preHandler: admin, schema: { params: bvid, querystring: Type.Object({ from: optionalText, to: optionalText }) } },
    (request) => library.stats(request.params.bvid, request.query.from, request.query.to),
  );

  app.get(
    '/api/sync-exclusions',
    {
      preHandler: admin,
      schema: {
        querystring: Type.Object({
          q: optionalText,
          page: Type.Integer({ minimum: 1, default: 1 }),
          page_size: Type.Integer({ minimum: 1, maximum: 100, default: 30 }),
        }),
      },
    },
    (request) => library.exclusions(request.query.q, request.query.page, request.query.page_size),
  );
  app.delete(
    '/api/sync-exclusions/:aid(^.+)',
    { preHandler: admin, schema: { params: Type.Object({ aid: int64() }) } },
    (request) => library.restore(integer(request.params.aid)),
  );

  app.get(
    '/api/folders',
    { preHandler: admin, schema: { querystring: Type.Object({ remote: Type.Boolean({ default: true }) }) } },
    (request) => folders.list(request.query.remote),
  );
  app.post(
    '/api/folders',
    {
      preHandler: admin,
      schema: {
        body: Type.Object({
          media_id: int64(true),
          monitored: Type.Boolean({ default: false }),
          since: optionalText,
        }),
      },
    },
    async (request, reply) => {
      const result = await folders.add(integer(request.body.media_id), request.body.monitored, request.body.since);
      reply.code(201);
      return result;
    },
  );

  const media = Type.Object({ media_id: int64() });
  app.patch(
    '/api/folders/:media_id(^.+)',
    {
      preHandler: admin,
      schema: {
        params: media,
        body: Type.Object({
          monitored: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
          quality_policy: Type.Optional(
            Type.Union([Type.String({ pattern: '^(best|max:[0-9a-zA-Z+]+)$' }), Type.Null()]),
          ),
          full_comment_mode: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
          since: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        }),
      },
    },
    (request) => folders.patch(integer(request.params.media_id), request.body),
  );
  app.post(
    '/api/folders/:media_id(^.+)/sync',
    {
      preHandler: admin,
      schema: { params: media, querystring: Type.Object({ full: Type.Boolean({ default: false }) }) },
    },
    (request, reply) => {
      reply.code(202);
      return folders.enqueue(integer(request.params.media_id), request.query.full);
    },
  );

  const optionalPolicy = Type.Optional(
      Type.Union([Type.String({ pattern: '^(best|max:[0-9a-zA-Z+]+)$' }), Type.Null()]),
    ),
    subscription = Type.Object({ id: int64() });
  app.get('/api/subscriptions', { preHandler: admin }, () => subscriptions.list());
  app.post(
    '/api/subscriptions',
    {
      preHandler: admin,
      schema: {
        body: Type.Object({
          input: Type.String({ minLength: 1, maxLength: 500 }),
          since: optionalText,
          monitored: Type.Boolean({ default: true }),
          quality_policy: optionalPolicy,
          full_comment_mode: Type.Boolean({ default: false }),
        }),
      },
    },
    async (request, reply) => {
      const { input, ...options } = request.body;
      const result = await subscriptions.add(input, options);
      reply.code(201);
      return result;
    },
  );
  app.patch(
    '/api/subscriptions/:id(^.+)',
    {
      preHandler: admin,
      schema: {
        params: subscription,
        body: Type.Object({
          monitored: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
          since: Type.Optional(Type.Union([Type.String(), Type.Null()])),
          quality_policy: optionalPolicy,
          full_comment_mode: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
        }),
      },
    },
    (request) => subscriptions.patch(integer(request.params.id), request.body),
  );
  app.delete('/api/subscriptions/:id(^.+)', { preHandler: admin, schema: { params: subscription } }, (request) =>
    subscriptions.remove(integer(request.params.id)),
  );
  app.post(
    '/api/subscriptions/:id(^.+)/sync',
    { preHandler: admin, schema: { params: subscription } },
    (request, reply) => {
      reply.code(202);
      // 手动同步总是完整扫描合集与系列，不按条目总数跳过。
      return subscriptions.enqueue(integer(request.params.id), true);
    },
  );
}
