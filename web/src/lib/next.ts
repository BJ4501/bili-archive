export const LOGIN_PATH = '/login'

export function safeNext(next: unknown): string {
  const value = Array.isArray(next) ? next[0] : next
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/'
  if (value.includes('\\') || /[\u0000-\u001f]/.test(value)) return '/'
  const path = value.split(/[?#]/, 1)[0] ?? ''
  return path === LOGIN_PATH ? '/' : value
}

export function loginLocation(fullPath: string): { path: string; query: Record<string, string> } {
  const next = safeNext(fullPath)
  return next === '/' ? { path: LOGIN_PATH, query: {} } : { path: LOGIN_PATH, query: { next } }
}
