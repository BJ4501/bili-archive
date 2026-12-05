import { localToIso, toLocalInput } from '@/shared/lib/format';

/** 表单校验结果；预期的输入错误通过 error 返回，不中断其他字段校验。 */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = <T>(error: string): Parsed<T> => ({ ok: false, error });

const DURATION_UNITS: [string, number][] = [
  ['d', 86400],
  ['h', 3600],
  ['m', 60],
  ['s', 1],
];
const UNIT_SECONDS = Object.fromEntries(DURATION_UNITS) as Record<string, number>;

/** 纯数字按秒处理，带单位时允许组合，如 1h30m；格式错误返回校验消息。 */
export function parseDuration(text: string): Parsed<number> {
  const value = text.trim().toLowerCase().replaceAll(' ', '');
  if (/^\d+(\.\d+)?$/.test(value)) return ok(Number(value));

  // 先校验整串，再提取各段，防止 matchAll 跳过夹杂的无效字符。
  if (!/^(\d+(\.\d+)?[smhd])+$/.test(value)) return fail('格式如 30m、1h30m、45s');

  let seconds = 0;
  for (const [, n, unit] of value.matchAll(/(\d+(?:\.\d+)?)([smhd])/g)) seconds += Number(n) * UNIT_SECONDS[unit!]!;

  return ok(seconds);
}

/** 四舍五入到整秒后拆成组合单位；无效或非正值显示为 0s。 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';

  let rest = Math.round(seconds);
  let out = '';
  for (const [unit, size] of DURATION_UNITS) {
    if (rest >= size) {
      out += `${Math.floor(rest / size)}${unit}`;
      rest %= size;
    }
  }

  return out;
}

/** 读取接口序列化的时长；缺失或无法解析时按零交给表单展示。 */
export function durationSeconds(serialized: unknown): number {
  const parsed = parseDuration(String(serialized ?? ''));
  return parsed.ok ? parsed.value : 0;
}

const SIZE_UNITS: Record<string, number> = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 };

/** 容量和带宽共用字节语法；KB 与 KiB 都按 1024 进位，可带 /s 后缀。 */
export function parseSize(text: string): Parsed<number> {
  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?(?:\/s)?$/i.exec(text.trim());
  if (!match) return fail('格式如 0、500KB、5MB、50GB');

  return ok(Math.floor(Number(match[1]) * SIZE_UNITS[match[2]!.toLowerCase()]!));
}

/** 仅在整除时换成较大单位，避免编辑后因格式化舍入改变原始字节数。 */
export function formatSize(bytes: number): string {
  for (const [unit, size] of [
    ['TB', 1024 ** 4],
    ['GB', 1024 ** 3],
    ['MB', 1024 ** 2],
    ['KB', 1024],
  ] as const) {
    if (bytes >= size && bytes % size === 0) return `${bytes / size}${unit}`;
  }

  return String(bytes);
}

export const formatRatio = (ratio: number): string => `${Number((ratio * 100).toFixed(4))}%`;

/** 百分数和小数统一转为 0～1 的比例，限制小数尾差以便比较设置变更。 */
export function parseRatio(text: string): Parsed<number> {
  const value = text.trim();
  const match = /^(\d+(?:\.\d+)?)\s*(%?)$/.exec(value);
  if (!match) return fail('格式如 10% 或 0.1');

  const ratio = match[2] ? Number(match[1]) / 100 : Number(match[1]);
  if (ratio > 1) return fail('不能超过 100%');

  return ok(Number(ratio.toFixed(6)));
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** 规范化逗号分隔的静默时间窗；允许跨午夜，空输入表示不限制。 */
export function parseQuietHours(text: string): Parsed<string> {
  const windows: string[] = [];
  for (const part of text
    .split(/[,，]/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(part);
    if (!match) return fail(`时间窗格式错误：${part}（如 01:00-07:00）`);

    const [h1, m1, h2, m2] = match.slice(1).map(Number) as [number, number, number, number];
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return fail(`时间超出范围：${part}`);
    windows.push(`${pad(h1)}:${pad(m1)}-${pad(h2)}:${pad(m2)}`);
  }

  return ok(windows.join(','));
}

export const QUALITY_CAPS = [
  '240p',
  '360p',
  '480p',
  '720p',
  '720p60',
  '1080p',
  '1080p+',
  '1080p60',
  '4k',
  'hdr',
  'dolby',
  '8k',
] as const;

/** 除预设清晰度外也接受数字 qn，保留服务端支持的策略表达方式。 */
export function parseQualityPolicy(text: string): Parsed<string> {
  const value = text.trim().toLowerCase();
  if (value === 'best') return ok(value);

  const cap = value.startsWith('max:') ? value.slice(4) : null;
  if (cap !== null && ((QUALITY_CAPS as readonly string[]).includes(cap) || /^\d+$/.test(cap))) return ok(value);
  return fail('清晰度策略应为 best 或 max:<清晰度>，如 max:1080p');
}

export function qualityPolicyLabel(policy: string): string {
  return policy === 'best' ? '最高可用' : policy.startsWith('max:') ? `最高 ${policy.slice(4).toUpperCase()}` : policy;
}

export const CODECS = ['avc', 'hevc', 'av1'] as const;

/** 编码顺序就是选择优先级，不排序；未知或重复编码作为输入错误返回。 */
export function parseCodecs(text: string): Parsed<string> {
  const items = text
    .split(/[,，\s]+/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  if (!items.length) return fail('至少选择一种编码');

  const unknown = items.find((c) => !(CODECS as readonly string[]).includes(c));
  if (unknown) return fail(`未知编码：${unknown}（可选 avc、hevc、av1）`);
  if (new Set(items).size !== items.length) return fail('编码不能重复');

  return ok(items.join(','));
}

function parseNumber(
  text: string,
  options: { integer?: boolean; min?: number; exclusiveMin?: number },
): Parsed<number> {
  const value = text.trim();
  if (!/^\d+(\.\d+)?$/.test(value)) return fail('请输入数字');

  const n = Number(value);
  if (options.integer && !Number.isInteger(n)) return fail('请输入整数');
  if (options.min !== undefined && n < options.min) return fail(`不能小于 ${options.min}`);
  if (options.exclusiveMin !== undefined && n <= options.exclusiveMin) return fail(`必须大于 ${options.exclusiveMin}`);

  return ok(n);
}

function parseUrl(text: string): Parsed<string> {
  const value = text.trim();
  if (!value) return ok('');

  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return ok(value);
  } catch {
    // 解析失败和不支持的协议共用下方的字段错误提示。
  }

  return fail('请输入 http(s) 地址或留空');
}

export type FieldKind =
  'duration' | 'integer' | 'rate' | 'size' | 'ratio' | 'quiet' | 'quality' | 'codecs' | 'bool' | 'url' | 'datetime';

/** 表单展示与解析共用的字段定义，避免 UI 和提交格式各自维护规则。 */
export interface SettingField {
  key: string;
  label: string;
  kind: FieldKind;
  group: string;
  hint?: string;
  /** 下载间隔允许为零，轮询间隔有下限，按字段分别约束。 */
  minSeconds?: number;
}

export const SETTING_GROUPS = ['清晰度', '下载节奏', '限流', '刷新策略', '磁盘', '外部地址'] as const;

export const SETTING_FIELDS: SettingField[] = [
  { key: 'quality_policy', label: '清晰度策略', kind: 'quality', group: '清晰度', hint: 'best 或 max:<清晰度>' },
  { key: 'codec_preference', label: '编码偏好', kind: 'codecs', group: '清晰度', hint: '按优先级，如 avc,hevc,av1' },
  { key: 'hdr', label: '下载 HDR/杜比视界', kind: 'bool', group: '清晰度' },
  { key: 'extra_audio', label: '额外音轨（杜比/Hi-Res）', kind: 'bool', group: '清晰度' },
  {
    key: 'download_interval',
    label: '下载间隔',
    kind: 'duration',
    group: '下载节奏',
    hint: '两个视频开始下载的最小间隔',
    minSeconds: 0,
  },
  { key: 'download_concurrency', label: '并发下载数', kind: 'integer', group: '下载节奏' },
  { key: 'bandwidth_limit', label: '带宽上限', kind: 'size', group: '下载节奏', hint: '每秒字节数，0 为不限，如 5MB' },
  {
    key: 'quiet_hours',
    label: 'P1 静默时间窗',
    kind: 'quiet',
    group: '下载节奏',
    hint: '如 01:00-07:00,12:00-13:00；留空不限',
  },
  { key: 'rate_limit_rps', label: 'API 速率（次/秒）', kind: 'rate', group: '限流' },
  {
    key: 'poll_interval',
    label: '收藏夹轮询间隔',
    kind: 'duration',
    group: '刷新策略',
    hint: '不少于 10m',
    minSeconds: 600,
  },
  {
    key: 'favorite_since',
    label: '收藏夹默认归档起点',
    kind: 'datetime',
    group: '刷新策略',
    hint: '只自动归档此时间之后收藏的视频；留空不限制。前移起点会为跟随全局的收藏夹补录',
  },
  { key: 'history_danmaku_enabled', label: '回填历史弹幕（P4，需登录）', kind: 'bool', group: '刷新策略' },
  {
    key: 'disk_min_free_ratio',
    label: '最低剩余比例',
    kind: 'ratio',
    group: '磁盘',
    hint: '剩余低于该比例或下方容量即暂停 P1 下载并告警，如 10%',
  },
  { key: 'disk_min_free_bytes', label: '最低剩余容量', kind: 'size', group: '磁盘', hint: '如 50GB；0 为不按容量判断' },
  { key: 'public_base_url', label: '外部访问地址', kind: 'url', group: '外部地址', hint: '生成签名 URL 用' },
  { key: 'webhook_url', label: '告警 Webhook', kind: 'url', group: '外部地址' },
];

export type FormValue = string | boolean;
export type SettingsForm = Record<string, FormValue>;

/** 将接口值转换为可编辑形式；布尔开关不转成文本。 */
export function toFormValue(field: SettingField, raw: unknown): FormValue {
  switch (field.kind) {
    case 'bool':
      return Boolean(raw);
    case 'duration':
      return formatDuration(durationSeconds(raw));
    case 'size':
      return formatSize(Number(raw) || 0);
    case 'ratio':
      return formatRatio(Number(raw) || 0);
    case 'datetime':
      return raw ? toLocalInput(String(raw)) : '';
    default:
      return raw === null || raw === undefined ? '' : String(raw);
  }
}

/** 只映射已声明的可编辑字段，不将未知服务端设置加入表单。 */
export function toForm(values: Record<string, unknown>): SettingsForm {
  return Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, toFormValue(f, values[f.key])]));
}

/** 转回设置 API 的字段值；时长统一带 s 后缀，并校验字段自身的下限。 */
export function parseField(field: SettingField, value: FormValue): Parsed<unknown> {
  if (field.kind === 'bool') return ok(Boolean(value));

  const text = String(value);
  switch (field.kind) {
    case 'duration': {
      const parsed = parseDuration(text);
      if (!parsed.ok) return parsed;
      if (field.minSeconds !== undefined && parsed.value < field.minSeconds)
        return fail(`不能小于 ${formatDuration(field.minSeconds)}`);
      return ok(`${parsed.value}s`);
    }
    case 'integer':
      return parseNumber(text, { integer: true, min: 1 });
    case 'rate':
      return parseNumber(text, { exclusiveMin: 0 });
    case 'size':
      return parseSize(text);
    case 'ratio':
      return parseRatio(text);
    case 'quiet':
      return parseQuietHours(text);
    case 'quality':
      return parseQualityPolicy(text);
    case 'codecs':
      return parseCodecs(text);
    case 'url':
      return parseUrl(text);
    case 'datetime': {
      const trimmed = text.trim();
      if (!trimmed) return ok('');
      const iso = localToIso(trimmed);
      return iso ? ok(iso) : fail('请选择有效的日期时间或留空');
    }
  }
}

/** 可解析字段的变化与逐字段错误；存在错误时由调用方阻止整次提交。 */
export interface SettingsDiff {
  changes: Record<string, unknown>;
  errors: Record<string, string>;
}

/** 比较规范化后的生效值和草稿，避免 30m 与 1800s 之类的等价值被重复提交。 */
export function diffSettings(form: SettingsForm, effective: Record<string, unknown>): SettingsDiff {
  const changes: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const field of SETTING_FIELDS) {
    const next = parseField(field, form[field.key] ?? '');
    if (!next.ok) {
      errors[field.key] = next.error;
      continue;
    }

    const current = parseField(field, toFormValue(field, effective[field.key]));
    if (!current.ok || current.value !== next.value) changes[field.key] = next.value;
  }

  return { changes, errors };
}
