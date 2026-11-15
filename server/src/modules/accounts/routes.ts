import qrcode from 'qrcode';
import { Type } from 'typebox';
import { int64, type HttpApp } from '../../infrastructure/http/schema.js';
import { integer } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import type { AccountsService } from './service.js';

/** B 站账号管理只向管理员开放；扫码成功响应不向浏览器返回远端凭证。 */
export function registerAccountRoutes(app: HttpApp, accounts: AccountsService, auth: AuthService): void {
  const onRequest = requireAdmin(auth);
  app.post('/api/bili/qrcode', { onRequest }, async () => {
    const ticket = await accounts.startQr();
    return { ...ticket, svg: await qrcode.toString(ticket.url, { type: 'svg' }) };
  });

  app.get(
    '/api/bili/qrcode/:key(^.+)/status',
    {
      onRequest,
      schema: { params: Type.Object({ key: Type.String() }) },
    },
    async (request) => {
      const result = await accounts.pollQr(request.params.key);
      return { state: result.state, message: result.message };
    },
  );

  app.post(
    '/api/bili/cookie',
    {
      onRequest,
      schema: {
        body: Type.Object(
          {
            cookie: Type.String({ minLength: 1 }),
            refresh_token: Type.Optional(Type.Union([Type.String(), Type.Null()])),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => ({
      warnings: await accounts.importCookies(request.body.cookie, request.body.refresh_token),
      status: accounts.status(),
    }),
  );

  app.put(
    '/api/bili/mode',
    {
      onRequest,
      schema: {
        body: Type.Object(
          {
            mode: Type.Union([Type.Literal('main'), Type.Literal('alt')]),
            target_mid: Type.Optional(Type.Union([int64(true), Type.Null()])),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      await accounts.switchMode(
        request.body.mode,
        request.body.target_mid == null ? null : integer(request.body.target_mid),
      );
      return accounts.status();
    },
  );

  app.get('/api/bili/status', { onRequest }, () => accounts.status());
}
