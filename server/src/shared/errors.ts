import type { JsonValue } from './json.js';

export type ErrorKind =
  'bad_request' | 'invalid' | 'not_found' | 'conflict' | 'unauthorized' | 'forbidden' | 'unavailable';

/** 业务层只携带错误类别和可公开的详情，具体 HTTP 状态由传输层映射。 */
export class DomainError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly detail: JsonValue,
  ) {
    super(typeof detail === 'string' ? detail : kind);
  }
}
