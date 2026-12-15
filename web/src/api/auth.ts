import { ApiError, markAuthenticated, request } from './client';

/** 密码被拒绝时返回 false，不触发全局跳转；其他请求错误继续抛出。 */
export async function login(password: string): Promise<boolean> {
  try {
    await request('/api/auth/login', { method: 'POST', body: { password }, redirectOn401: false });
    markAuthenticated(true);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return false;
    throw error;
  }
}

/** 请求注销会话；失败由调用方处理，避免与退出流程重复触发登录跳转。 */
export async function logout(): Promise<void> {
  try {
    await request('/api/auth/logout', { method: 'POST', redirectOn401: false });
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
  }
  markAuthenticated(false);
}
