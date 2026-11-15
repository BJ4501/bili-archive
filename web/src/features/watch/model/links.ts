/** t 参数仅接受非负十进制秒数；同名参数取首值，格式不符时不执行跳转。 */
export function parseStartTime(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !/^\d+(\.\d+)?$/.test(raw)) return null;

  return Number(raw);
}
