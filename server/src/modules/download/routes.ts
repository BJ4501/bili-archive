import type { FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import { SESSION_COOKIE } from '../auth/signatures.js';
import type { MediaFile, MediaService } from './media.js';

/** 媒体直连接受会话、只读 Token 或签名 URL；管理端清单和字幕接口仅接受管理员。 */
export function registerMediaRoutes(app: HttpApp, media: MediaService, auth: AuthService, root: string): void {
  const admin = requireAdmin(auth),
    cid = Type.Object({ cid: int64() }),
    quality = Type.Object({ qn: Type.Optional(Type.Integer()) });

  const access = async (request: FastifyRequest) => {
    const url = new URL(request.url, 'http://localhost');
    auth.mediaAccess(request.cookies[SESSION_COOKIE], request.headers.authorization, url.pathname, url.searchParams);
  };

  const send = (reply: FastifyReply, file: MediaFile) => {
    reply.type(file.type);
    if (file.cacheControl) reply.header('Cache-Control', file.cacheControl);
    if (file.filename) reply.header('Content-Disposition', `attachment; filename="${file.filename}"`);
    return reply.sendFile(file.path, root, { cacheControl: false });
  };

  app.route({
    method: ['GET', 'HEAD'],
    url: '/media/track/:track_id(^.+)',
    onRequest: access,
    schema: { params: Type.Object({ track_id: int64() }) },
    handler: async (request, reply) => send(reply, await media.track(integer(request.params.track_id))),
  });
  app.get(
    '/media/covers/:bvid(^.+)',
    {
      onRequest: access,
      schema: {
        params: Type.Object({ bvid: Type.String() }),
        querystring: Type.Object({ w: Type.Optional(Type.Integer()) }),
      },
    },
    async (request, reply) => send(reply, await media.cover(request.params.bvid, request.query.w)),
  );
  app.get(
    '/media/export/:cid(^.+).mp4',
    { onRequest: access, schema: { params: cid, querystring: quality } },
    async (request, reply) => send(reply, await media.export(integer(request.params.cid), request.query.qn)),
  );

  app.get(
    '/api/pages/:cid(^.+)/manifest.mpd',
    { onRequest: admin, schema: { params: cid, querystring: quality } },
    (request, reply) =>
      reply.type('application/dash+xml').send(media.manifest(integer(request.params.cid), request.query.qn)),
  );
  app.get('/api/pages/:cid(^.+)/subtitles', { onRequest: admin, schema: { params: cid } }, (request) =>
    media.subtitles(integer(request.params.cid)),
  );
  app.get(
    '/api/pages/:cid(^.+)/subtitles/:lang(^.+).vtt',
    { onRequest: admin, schema: { params: Type.Object({ cid: int64(), lang: Type.String() }) } },
    async (request, reply) => send(reply, await media.subtitle(integer(request.params.cid), request.params.lang)),
  );
}
