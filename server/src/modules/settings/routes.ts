import { Type } from 'typebox';
import type { HttpApp } from '../../infrastructure/http/schema.js';
import { object } from '../../shared/json.js';
import { requireAdmin } from '../auth/guards.js';
import type { AuthService } from '../auth/service.js';
import type { SettingsService } from './service.js';

/** 管理员可查看及更新运行覆盖，允许字段与整批校验由设置服务负责。 */
export function registerSettingsRoutes(app: HttpApp, settings: SettingsService, auth: AuthService): void {
  const onRequest = requireAdmin(auth);
  app.get('/api/settings', { onRequest }, () => settings.describe());

  app.put(
    '/api/settings',
    {
      onRequest,
      schema: { body: Type.Record(Type.String(), Type.Unknown()) },
    },
    (request) => settings.update(object(request.body)),
  );
}
