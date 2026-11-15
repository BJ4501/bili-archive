import type { JsonValue } from './json.js';

export type ErrorKind =
  'bad_request' | 'invalid' | 'not_found' | 'conflict' | 'unauthorized' | 'forbidden' | 'unavailable';
export class DomainError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly detail: JsonValue,
  ) {
    super(typeof detail === 'string' ? detail : kind);
  }
}
