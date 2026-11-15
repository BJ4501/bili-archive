import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from './guards.js';
import type { AuthService } from './service.js';
import { SESSION_COOKIE, SESSION_TTL } from './signatures.js';

/** 登录颁发管理员 Cookie，Token 管理另受管理员会话保护。 */
export function registerAuthRoutes(app: HttpApp, auth: AuthService): void {
  app.post(
    '/api/auth/login',
    {
      schema: { body: Type.Object({ password: Type.String() }, { additionalProperties: false }) },
    },
    async (request, reply) => {
      const session = await auth.login(request.body.password);
      reply.setCookie(SESSION_COOKIE, session, {
        path: '/',
        maxAge: SESSION_TTL,
        httpOnly: true,
        sameSite: 'lax',
        secure: request.protocol === 'https',
      });
      return { ok: true };
    },
  );

  // 会话无服务端记录，登出只清除浏览器 Cookie，不撤销其他已签发会话。
  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/', sameSite: 'lax' });
    return { ok: true };
  });

  const onRequest = requireAdmin(auth);
  app.get('/api/tokens', { onRequest }, () => ({ items: auth.listTokens() }));

  app.post(
    '/api/tokens',
    {
      onRequest,
      schema: {
        body: Type.Object(
          {
            name: Type.String({ minLength: 1, maxLength: 128 }),
            scopes: Type.Optional(Type.Array(Type.String(), { default: ['us:read'] })),
          },
          { additionalProperties: false },
        ),
      },
    },
    (request, reply) => {
      reply.code(201);
      return auth.createToken(request.body.name, request.body.scopes ?? ['us:read']);
    },
  );

  // Fastify 的裸参数会匹配空串，非空约束保留旧入口的尾斜杠重定向。
  app.delete(
    '/api/tokens/:token_id(^.+)',
    {
      onRequest,
      schema: { params: Type.Object({ token_id: int64() }) },
    },
    (request) => auth.revokeToken(integer(request.params.token_id)),
  );
}
