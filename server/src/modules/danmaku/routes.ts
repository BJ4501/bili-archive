import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import { assStyle, toAss, toXml } from './export.js';
import type { DanmakuService } from './service.js';

const assFile = (cid: bigint) => `attachment; filename="${cid}.ass"`;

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
          .header('Content-Disposition', assFile(cid))
          .send(toAss(danmaku.window(cid, from, to).rows));
      return danmaku.json(cid, from, to);
    },
  );

  // 屏蔽规则可能很长且含正则，放在请求体中避免查询串超长。
  app.post(
    '/api/pages/:cid(^.+)/danmaku/ass',
    {
      onRequest: requireAdmin(auth),
      schema: {
        params: Type.Object({ cid: int64() }),
        body: Type.Object(
          {
            width: Type.Integer({ minimum: 16, maximum: 7680 }),
            height: Type.Integer({ minimum: 16, maximum: 4320 }),
            opacity: Type.Number({ minimum: 0.1, maximum: 1 }),
            area: Type.Union([Type.Literal(0.25), Type.Literal(0.5), Type.Literal(1)]),
            font_scale: Type.Number({ minimum: 0.5, maximum: 2 }),
            density: Type.Number({ minimum: 0, maximum: 1 }),
            scroll: Type.Boolean(),
            top: Type.Boolean(),
            bottom: Type.Boolean(),
            blocked: Type.Array(Type.String({ maxLength: 500 }), { maxItems: 200 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    (request, reply) => {
      const cid = integer(request.params.cid),
        { scroll, top, bottom, density, blocked, ...style } = request.body;
      return reply
        .type('text/x-ssa; charset=utf-8')
        .header('Content-Disposition', assFile(cid))
        .send(toAss(danmaku.window(cid).rows, assStyle(style), { kinds: { scroll, top, bottom }, density, blocked }));
    },
  );
}
