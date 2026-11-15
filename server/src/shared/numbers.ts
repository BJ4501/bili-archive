/** 保持 Python 的 ties-to-even 舍入，避免字幕和弹幕在半毫秒边界偏移。 */
export function roundEven(value: number): number {
  return Math.abs(value % 1) === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
}
