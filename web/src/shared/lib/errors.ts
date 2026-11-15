import { ApiError } from '@/api/client';

export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.status === 404 ? '未找到' : error.message;
  return error instanceof Error ? error.message : String(error);
}
