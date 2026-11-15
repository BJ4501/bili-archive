import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Ajv, type AnySchema, type ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import { Type } from 'typebox';

export type HttpApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;
type Schema = Record<string, unknown>;

/** 先匹配十进制字符串，避免 AJV 把超出安全范围的 URL ID 强制转为 Number。 */
export function int64(positive = false) {
  return Type.Union(
    [
      Type.String({ pattern: positive ? '^\\+?[1-9][0-9]*$' : '^[+-]?[0-9]+$' }),
      Type.Integer({ minimum: positive ? 1 : Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
    ],
    { 'x-int64': true },
  );
}

// lossless-json 读出的 bigint 先转十进制字符串，再交给 AJV 检查类型与 64 位范围。
function normalized(input: unknown, schema: Schema): unknown {
  if (schema['x-int64'] && typeof input === 'bigint') return String(input);
  for (const branch of [...((schema.anyOf as Schema[]) ?? []), ...((schema.oneOf as Schema[]) ?? [])])
    input = normalized(input, branch);

  if (Array.isArray(input) && schema.items && typeof schema.items === 'object') {
    return input.map((value) => normalized(value, schema.items as Schema));
  }
  if (input && typeof input === 'object' && !Array.isArray(input) && schema.properties) {
    const properties = schema.properties as Record<string, Schema>;
    return Object.fromEntries(
      Object.entries(input).map(([key, value]) => [key, properties[key] ? normalized(value, properties[key]) : value]),
    );
  }

  return input;
}

/** 请求体不强制转换类型，URL 参数允许转换；默认值和额外字段按 Schema 处理。 */
export function installValidation(app: HttpApp): void {
  const validators = new Map<string, Ajv>();
  app.setValidatorCompiler(({ schema, httpPart }) => {
    let ajv = validators.get(httpPart ?? '');
    if (!ajv) {
      ajv = new Ajv({ coerceTypes: httpPart !== 'body', useDefaults: true, removeAdditional: true, strict: false });
      addFormats.default(ajv);
      ajv.addKeyword({
        keyword: 'x-int64',
        schemaType: 'boolean',
        validate: (enabled: boolean, value: unknown) => {
          if (!enabled) return true;
          try {
            if (typeof value !== 'number' && typeof value !== 'string') return false;
            const integer = BigInt(value);
            // 与 SQLite 有符号 64 位整数范围一致，上界不包含 2^63。
            return integer >= -(1n << 63n) && integer < 1n << 63n;
          } catch {
            return false;
          }
        },
      });
      validators.set(httpPart ?? '', ajv);
    }

    const validate = ajv.compile(schema as AnySchema);
    return (input: unknown) => {
      const value = normalized(input, schema as Schema);
      return validate(value) ? { value } : { error: validate.errors! };
    };
  });
}

/** 将 AJV 错误转为旧 HTTP 契约的 type、loc、msg，必填项缺失也定位到具体字段。 */
export function validationDetail(errors: ErrorObject[], part: string): Record<string, unknown>[] {
  return errors.map((error) => ({
    type: error.keyword === 'required' ? 'missing' : error.keyword,
    loc: [
      part === 'params' ? 'path' : part === 'querystring' ? 'query' : part,
      ...error.instancePath.split('/').slice(1).map(decodeURIComponent),
      ...(error.keyword === 'required' ? [error.params.missingProperty as string] : []),
    ],
    msg: error.keyword === 'required' ? 'Field required' : (error.message ?? 'Invalid input'),
  }));
}
