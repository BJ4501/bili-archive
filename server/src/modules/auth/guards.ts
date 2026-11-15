import type { FastifyReply, FastifyRequest } from 'fastify';
import { DomainError } from '../../shared/errors.js';
import { SESSION_COOKIE, type Scope } from './signatures.js';
import type { AuthService } from './service.js';

export function requireAdmin(auth: AuthService) {
  return async (request: FastifyRequest): Promise<void> => {
    if (!auth.isAdmin(request.cookies[SESSION_COOKIE])) throw new DomainError('unauthorized', 'login required');
  };
}

export function scopedActor(auth: AuthService, request: FastifyRequest, reply: FastifyReply, scope: Scope) {
  if (auth.isAdmin(request.cookies[SESSION_COOKIE])) return null;
  const token = auth.bearer(request.headers.authorization, scope);
  if (!token) {
    reply.header('WWW-Authenticate', 'Bearer');
    throw new DomainError('unauthorized', `login or Bearer token with ${scope} required`);
  }
  return token;
}

export function requireScope(auth: AuthService, scope: Scope) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    scopedActor(auth, request, reply, scope);
  };
}
