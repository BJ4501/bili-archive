import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import { toAss, toXml } from './export.js';
import type { DanmakuService } from './service.js';

/** 只导出本地弹幕；JSON、XML 和 ASS 共用相同时间窗口，不触发远端抓取。 */
export function registerDanmakuRoutes(app: HttpApp, danmaku: DanmakuService, auth: AuthService): void {
  app.get(
    '/api/pages/:cid(^.+)/danmaku',
    {
      onRequest: requireAdmin(auth),
      schema: {
        params: Type.Object({ cid: int64() }),
        querystring: Type.Object({
          from: Type.Optional(Type.Number({ minimum: 0 })),
          to: Type.Optional(Type.Number({ minimum: 0 })),
          format: Type.Optional(
            Type.Union([Type.Literal('json'), Type.Literal('xml'), Type.Literal('ass')], { default: 'json' }),
          ),
        }),
      },
    },
    (request, reply) => {
      const cid = integer(request.params.cid),
        { from, to, format } = request.query;
      if (format === 'xml') return reply.type('application/xml').send(toXml(cid, danmaku.window(cid, from, to).rows));
      if (format === 'ass')
        return reply
          .type('text/x-ssa; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="${cid}.ass"`)
          .send(toAss(danmaku.window(cid, from, to).rows));
      return danmaku.json(cid, from, to);
    },
  );
}
