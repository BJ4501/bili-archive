const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 将本地日期输入转为接口使用的 ISO 时间；空值或无效日期省略筛选条件。 */
export function localToIso(value: string): string | undefined {
  if (!value) return undefined;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** datetime-local 控件使用浏览器本地时间且不带时区；无效时间返回空字符串。 */
export function toLocalInput(value: string | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 按 1024 进位展示容量；缺失、负数或非有限值显示占位符，不当作零。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  return `${unit === 0 ? value : value.toFixed(1)} ${UNITS[unit]}`;
}

const pad = (n: number): string => String(n).padStart(2, '0');

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 展示整秒时长，满一小时后加入小时位；无效值显示占位符。 */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';

  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;

  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** 按浏览器本地时区展示日期；缺失或无效日期显示占位符。 */
export function formatDate(value: string | null | undefined): string {
  const date = toDate(value);
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : '—';
}

/** 按浏览器本地时区展示到分钟，不直接截取接口的 UTC 时间文本。 */
export function formatDateTime(value: string | null | undefined): string {
  const date = toDate(value);
  return date ? `${formatDate(value)} ${pad(date.getHours())}:${pad(date.getMinutes())}` : '—';
}

/** 评论和弹幕的时间戳以秒为单位，转换后沿用本地时间格式。 */
export const formatUnixTime = (seconds: number | null): string =>
  seconds === null ? '—' : formatDateTime(new Date(seconds * 1000).toISOString());

/** 以万、亿缩写计数；保留负号和真实的零，未知数值显示占位符。 */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';

  const short = (n: number, unit: string): string => `${Number(n.toFixed(1))}${unit}`;
  if (Math.abs(value) >= 1e8) return short(value / 1e8, '亿');
  if (Math.abs(value) >= 1e4) return short(value / 1e4, '万');

  return String(value);
}
