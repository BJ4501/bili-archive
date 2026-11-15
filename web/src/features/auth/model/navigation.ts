export const LOGIN_PATH = '/login';

export function safeNext(next: unknown): string {
  const value = Array.isArray(next) ? next[0] : next;
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\') || Array.from(value).some((char) => char.charCodeAt(0) < 32)) return '/';
  const path = value.split(/[?#]/, 1)[0] ?? '';
  return path === LOGIN_PATH ? '/' : value;
}

export function loginLocation(fullPath: string): string {
  const next = safeNext(fullPath);
  return next === '/' ? LOGIN_PATH : `${LOGIN_PATH}?${new URLSearchParams({ next })}`;
}
