export function parseStartTime(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !/^\d+(\.\d+)?$/.test(raw)) return null;
  return Number(raw);
}
