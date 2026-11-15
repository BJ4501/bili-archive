export const LOGIN_PATH = '/login';

/** 仅接受站内绝对路径；无效目标和登录页本身均回退到首页。 */
export function safeNext(next: unknown): string {
  const value = Array.isArray(next) ? next[0] : next;
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';

  // 拒绝会被浏览器规范化的反斜杠和控制字符，避免改变回跳地址的含义。
  if (value.includes('\\') || Array.from(value).some((char) => char.charCodeAt(0) < 32)) return '/';

  const path = value.split(/[?#]/, 1)[0] ?? '';
  return path === LOGIN_PATH ? '/' : value;
}

/** 将校验后的查询参数与锚点一并带入 next；首页无需额外的回跳参数。 */
export function loginLocation(fullPath: string): string {
  const next = safeNext(fullPath);
  return next === '/' ? LOGIN_PATH : `${LOGIN_PATH}?${new URLSearchParams({ next })}`;
}
