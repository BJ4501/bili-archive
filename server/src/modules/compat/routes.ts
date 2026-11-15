import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { DomainError } from '../../shared/errors.js';
import { integer, stringifyJson, type JsonValue } from '../../shared/json.js';
import type { AuthService } from '../auth/service.js';
import { SCOPES, SESSION_COOKIE, type Scope } from '../auth/signatures.js';
import type { CompatService } from './service.js';

const envelope = (data: JsonValue, code = 0, message = '0') => ({ code, message, ttl: 1, data });
const baseUrl = (request: FastifyRequest) => `${request.protocol}://${request.host}`;

/** 区分凭证无效与已认证但权限不足，管理员不返回 Token 身份。 */
function actor(auth: AuthService, request: FastifyRequest, reply: FastifyReply, scope: Scope) {
  if (auth.isAdmin(request.cookies[SESSION_COOKIE])) return null;

  const token = auth.bearer(request.headers.authorization, scope);
  if (token) return token;
  if (SCOPES.some((other) => other !== scope && auth.bearer(request.headers.authorization, other)))
    throw new DomainError('forbidden', `${scope} required`);

  reply.header('WWW-Authenticate', 'Bearer');
  throw new DomainError('unauthorized', `login or Bearer token with ${scope} required`);
}

/** 兼容接口保持 B 站 envelope；权限不足与无凭证分别返回 403 和 401。 */
export async function registerCompatRoutes(app: HttpApp, service: CompatService, auth: AuthService): Promise<void> {
  await app.register(
    async (instance) => {
      const router = instance.withTypeProvider<TypeBoxTypeProvider>(),
        actors = new WeakMap<FastifyRequest, ReturnType<typeof actor>>();
      router.addHook('onRequest', async (request, reply) => {
        actors.set(request, actor(auth, request, reply, request.method === 'POST' ? 'us:enqueue' : 'us:read'));
      });

      // 业务和校验错误转换为兼容 envelope，未知异常交给外层统一记录并返回 500。
      router.setErrorHandler<Error & { validation?: unknown }>((error, _request, reply) => {
        let status: number, message: string;
        if (error instanceof DomainError) {
          status = {
            bad_request: 400,
            invalid: 422,
            not_found: 404,
            conflict: 409,
            unauthorized: 401,
            forbidden: 403,
            unavailable: 503,
          }[error.kind];
          message = typeof error.detail === 'string' ? error.detail : stringifyJson(error.detail);
        } else if (error.validation) {
          status = 422;
          message = 'invalid request';
        } else throw error;

        reply
          .code(status)
          .send(
            envelope(
              null,
              ({ 400: -400, 401: -101, 403: -403, 404: -404, 422: -400 } as Record<number, number>)[status] ?? -500,
              message,
            ),
          );
      });

      const bvid = Type.String();
      router.get('/lookup', { schema: { querystring: Type.Object({ bvid }) } }, async (request) =>
        envelope(await service.lookup(request.query.bvid)),
      );
      router.get('/view', { schema: { querystring: Type.Object({ bvid }) } }, (request) =>
        envelope(service.view(request.query.bvid)),
      );

      router.get(
        '/playurl',
        {
          schema: {
            querystring: Type.Object({
              bvid,
              cid: int64(),
              qn: Type.Optional(Type.Integer()),
              mode: Type.Optional(Type.Union([Type.Literal('proxy'), Type.Literal('direct')], { default: 'proxy' })),
            }),
          },
        },
        (request) =>
          envelope(
            service.playurl(
              request.query.bvid,
              integer(request.query.cid),
              request.query.qn,
              request.query.mode ?? 'proxy',
              actors.get(request)?.id ?? null,
              baseUrl(request),
            ),
          ),
      );

      router.get(
        '/dm/seg.so',
        {
          schema: {
            querystring: Type.Object({ oid: int64(), segment_index: Type.Integer(), pid: Type.Optional(int64()) }),
          },
        },
        (request, reply) => {
          const body = service.segment(
            integer(request.query.oid),
            request.query.segment_index,
            request.query.pid === undefined ? undefined : integer(request.query.pid),
          );
          // 304 在此表示没有后续弹幕段，不是缓存协商命中。
          return body === null ? reply.code(304).send() : reply.type('application/octet-stream').send(body);
        },
      );

      router.get(
        '/reply/main',
        {
          schema: {
            querystring: Type.Object({
              oid: int64(),
              mode: Type.Optional(Type.Union([Type.Literal(2), Type.Literal(3)], { default: 3 })),
              pagination_str: Type.Optional(Type.String()),
            }),
          },
        },
        async (request) =>
          envelope(
            await service.mainComments(
              integer(request.query.oid),
              request.query.mode ?? 3,
              request.query.pagination_str,
            ),
          ),
      );
      router.get(
        '/reply/reply',
        {
          schema: {
            querystring: Type.Object({
              oid: int64(),
              root: int64(),
              pn: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
              ps: Type.Optional(Type.Integer({ minimum: 1, maximum: 49, default: 10 })),
            }),
          },
        },
        async (request) =>
          envelope(
            await service.nestedComments(
              integer(request.query.oid),
              integer(request.query.root),
              request.query.pn ?? 1,
              request.query.ps ?? 10,
            ),
          ),
      );
      router.get(
        '/subtitle/:cid/:lang(^.+).json',
        { schema: { params: Type.Object({ cid: int64(), lang: Type.String() }) } },
        async (request, reply) =>
          reply
            .type('application/json; charset=utf-8')
            .send(await service.subtitle(integer(request.params.cid), request.params.lang)),
      );
      router.post('/enqueue', { schema: { querystring: Type.Object({ bvid }) } }, async (request, reply) => {
        reply.code(202);
        return envelope(await service.enqueue(request.query.bvid));
      });
    },
    { prefix: '/compat' },
  );

  // 安装入口位于认证插件之外，脚本下载不要求会话，凭证由用户另行配置。
  app.route({
    method: ['GET', 'HEAD'],
    url: '/userscript/bili-archive.user.js',
    handler: async (request, reply) => {
      const body = await service.userscript(baseUrl(request));
      return reply
        .type('application/javascript; charset=utf-8')
        .header('Cache-Control', 'no-cache')
        .header('Content-Length', Buffer.byteLength(body))
        .send(request.method === 'HEAD' ? '' : body);
    },
  });
}
