import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import type { JobsService } from './jobs-service.js';
import type { OperationsService } from './service.js';

/** 管理员查看和操作后台任务，HTTP 仅校验请求并调用队列服务。 */
export function registerJobRoutes(app: HttpApp, jobs: JobsService, auth: AuthService): void {
  const admin = requireAdmin(auth),
    params = Type.Object({ job_id: int64() });

  app.get(
    '/api/jobs',
    {
      preHandler: admin,
      schema: {
        querystring: Type.Object({
          q: Type.Optional(Type.String({ maxLength: 200 })),
          include_video: Type.Optional(Type.Boolean()),
          status: Type.Optional(Type.String()),
          priority: Type.Optional(Type.Integer({ minimum: 0, maximum: 4 })),
          type: Type.Optional(Type.String()),
          page: Type.Integer({ minimum: 1, default: 1 }),
          page_size: Type.Integer({ minimum: 1, maximum: 200, default: 50 }),
        }),
      },
    },
    (request) => jobs.list(request.query),
  );
  app.post('/api/jobs/:job_id(^.+)/retry', { preHandler: admin, schema: { params } }, (request) =>
    jobs.retry(integer(request.params.job_id)),
  );
  app.post('/api/jobs/:job_id(^.+)/cancel', { preHandler: admin, schema: { params } }, (request) =>
    jobs.cancel(integer(request.params.job_id)),
  );
}

/** 管理统计和日志需管理员会话，Prometheus 抓取入口保持独立且不要求会话。 */
export function registerOperationsRoutes(app: HttpApp, operations: OperationsService, auth: AuthService): void {
  const admin = requireAdmin(auth),
    optional = Type.Optional(Type.String());
  app.get('/api/stats', { onRequest: admin }, () => operations.stats());
  app.get(
    '/api/stats/series',
    {
      onRequest: admin,
      schema: {
        querystring: Type.Object({
          metrics: Type.String({ default: '' }),
          from: optional,
          to: optional,
        }),
      },
    },
    (request) => operations.series(request.query.metrics, request.query.from, request.query.to),
  );

  app.get(
    '/api/logs',
    {
      onRequest: admin,
      schema: {
        querystring: Type.Object({
          level: Type.String({ default: 'INFO' }),
          since: optional,
          limit: Type.Integer({ minimum: 1, maximum: 2000, default: 200 }),
        }),
      },
    },
    (request) => operations.logs(request.query.level, request.query.since, request.query.limit),
  );

  app.get('/metrics', (_request, reply) =>
    reply.type('text/plain; version=0.0.4; charset=utf-8').send(operations.metrics()),
  );
}
