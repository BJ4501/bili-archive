import type { FastifyReply, FastifyRequest } from 'fastify';
import { DomainError } from '../../shared/errors.js';
import { SESSION_COOKIE, type Scope } from './signatures.js';
import type { AuthService } from './service.js';

/** 管理接口只接受 Web 会话，不接受脚本 Token 或媒体 URL 签名。 */
export function requireAdmin(auth: AuthService) {
  return async (request: FastifyRequest): Promise<void> => {
    if (!auth.isAdmin(request.cookies[SESSION_COOKIE])) throw new DomainError('unauthorized', 'login required');
  };
}

/** 管理员返回 null，脚本返回有指定权限的 Token；不满足条件时设置认证头并报 401。 */
export function scopedActor(auth: AuthService, request: FastifyRequest, reply: FastifyReply, scope: Scope) {
  if (auth.isAdmin(request.cookies[SESSION_COOKIE])) return null;

  const token = auth.bearer(request.headers.authorization, scope);
  if (!token) {
    reply.header('WWW-Authenticate', 'Bearer');
    throw new DomainError('unauthorized', `login or Bearer token with ${scope} required`);
  }

  return token;
}

/** 将会话或脚本权限校验包装为路由钩子，不向处理器传递凭证内容。 */
export function requireScope(auth: AuthService, scope: Scope) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    scopedActor(auth, request, reply, scope);
  };
}
