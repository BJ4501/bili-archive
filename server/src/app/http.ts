import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Fastify, { LogController, type FastifyBaseLogger, type HTTPMethods } from 'fastify';
import type { ErrorObject } from 'ajv';
import type { Settings } from '../config/settings.js';
import { installValidation, validationDetail, type HttpApp } from '../infrastructure/http/schema.js';
import { CookieParseError } from '../integrations/bilibili/credentials.js';
import { BiliApiError, BiliError, CircuitOpenError, RiskControlError } from '../integrations/bilibili/errors.js';
import { DomainError } from '../shared/errors.js';
import { parseJson, stringifyJson } from '../shared/json.js';
import { isSpaPath, registerWeb } from './web.js';

/** 组装 HTTP 协议边界：保真 JSON、请求校验、错误映射及静态资源回退。 */
export async function createHttp(settings: Settings, logger: FastifyBaseLogger, version: string): Promise<HttpApp> {
  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
    exposeHeadRoutes: false,
    trustProxy: ['127.0.0.1', '::1'],
    bodyLimit: 16 * 1024 * 1024,
    routerOptions: { querystringParser: (query) => Object.fromEntries(new URLSearchParams(query)) },
  }).withTypeProvider<TypeBoxTypeProvider>();

  installValidation(app);
  // 默认 JSON.parse 会先舍入超出安全范围的整数，必须在入口保留 bigint。
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    try {
      // 无 body 的入队等 POST 也可能带 JSON Content-Type；空串不等于损坏的 JSON。
      done(null, body.length ? parseJson(String(body)) : undefined);
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  // 有无响应 Schema 都走同一序列化器，避免 bigint 被转坏或触发默认序列化错误。
  app.setReplySerializer((data) => stringifyJson(data));
  app.setSerializerCompiler(() => (data) => stringifyJson(data));
  await app.register(cookie);

  // 跨站入口供脚本携带 Bearer 凭证使用，不开放跨站管理员会话 Cookie。
  if (settings.cors_origins.length) {
    await app.register(cors, {
      origin: settings.cors_origins,
      methods: ['GET', 'HEAD', 'POST', 'OPTIONS'],
      allowedHeaders: ['Range', 'Authorization', 'Content-Type'],
      exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length'],
      maxAge: 600,
      credentials: false,
      optionsSuccessStatus: 200,
    });
  }

  // 仅在非生产环境或显式开启时暴露 API 文档，避免生产实例对外公开接口结构。
  if (settings.api_docs_enabled) {
    await app.register(swagger, { openapi: { info: { title: 'Bili-Archive', version } } });
    await app.register(swaggerUi, { routePrefix: '/docs' });
    app.get('/openapi.json', { schema: { hide: true }, exposeHeadRoute: true }, () => app.swagger());
    app.get('/redoc', { schema: { hide: true }, exposeHeadRoute: true }, (_request, reply) =>
      reply.type('text/html').send(`<!doctype html>
<html><head><title>Bili-Archive - ReDoc</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; padding: 0; }</style></head>
<body><redoc spec-url="/openapi.json"></redoc>
<script src="https://cdn.jsdelivr.net/npm/redoc@2/bundles/redoc.standalone.js"></script></body></html>`),
    );
  }

  const web = registerWeb(app, settings.web_dist_dir);
  // 已知错误保留公开契约，未知异常只记服务端日志，不把内部错误详情返回客户端。
  app.setErrorHandler<Error & { validation?: ErrorObject[]; validationContext?: string; statusCode?: number }>(
    (error, request, reply) => {
      let status = 500,
        detail: unknown = 'Internal Server Error';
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
        detail = error.detail;
      } else if (error.validation) {
        status = 422;
        detail = validationDetail(error.validation, error.validationContext ?? 'body');
      } else if (error instanceof SyntaxError) {
        status = 422;
        detail = [{ type: 'json_invalid', loc: ['body'], msg: 'JSON decode error' }];
      } else if (error instanceof CookieParseError) {
        status = 422;
        detail = error.message;
      } else if (error instanceof BiliError) {
        status = error instanceof CircuitOpenError || error instanceof RiskControlError ? 503 : 502;
        detail =
          status === 503
            ? error.message
            : error instanceof BiliApiError
              ? `bilibili error ${error.code}`
              : 'bilibili unreachable';
      } else if (error.statusCode && error.statusCode < 500) {
        status = error.statusCode;
        detail = error.message;
      } else request.log.error({ err: error }, 'request failed');
      reply.code(status).send({ detail });
    },
  );

  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?', 1)[0]!;
    const methods: HTTPMethods[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
    const allowed = methods.filter((method) => app.findRoute({ method, url: path }));
    if (allowed.length)
      return reply.header('Allow', allowed.join(', ')).code(405).send({ detail: 'Method Not Allowed' });

    const alternate = path.endsWith('/') ? path.slice(0, -1) : `${path}/`;
    if (app.findRoute({ method: request.method as HTTPMethods, url: alternate })) {
      return reply.redirect(`${alternate}${request.url.slice(path.length)}`, 307);
    }

    // 先处理方法和尾斜杠，再允许前端路由回退，不能把 API 错误吞成 index.html。
    if (web && ['GET', 'HEAD'].includes(request.method) && isSpaPath(path)) return web(path, reply);
    return reply.code(404).send({ detail: 'Not Found' });
  });

  return app;
}
