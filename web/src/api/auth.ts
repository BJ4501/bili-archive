import { ApiError, request } from './client';

export async function login(password: string): Promise<boolean> {
  try {
    await request('/api/auth/login', { method: 'POST', body: { password }, redirectOn401: false });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return false;
    throw error;
  }
}

export async function logout(): Promise<void> {
  await request('/api/auth/logout', { method: 'POST', redirectOn401: false });
}
