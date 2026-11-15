import { ApiError } from '@/api/client';

/** 将未知异常转为展示文本；404 统一简化为「未找到」，其余保留错误信息。 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.status === 404 ? '未找到' : error.message;
  return error instanceof Error ? error.message : String(error);
}
