import { join, resolve } from 'node:path';
import type { JsonObject } from '../shared/json.js';
import { apiTime, parseTime } from '../shared/time.js';

/** 一天内的秒数区间，start 大于 end 时跨午夜，端点按左闭右开处理。 */
export type QuietWindow = {
  start: number;
  end: number;
};

/** 可热更新的运行参数；间隔以秒计，带宽以字节/秒计，容量以字节计。 */
export interface RuntimeSettings {
  poll_interval: number;
  download_interval: number;
  download_concurrency: number;
  bandwidth_limit: number;
  quiet_hours: QuietWindow[];
  rate_limit_rps: number;
  public_base_url: string;
  webhook_url: string;
  quality_policy: string;
  codec_preference: string[];
  hdr: boolean;
  extra_audio: boolean;
  history_danmaku_enabled: boolean;
  favorite_since: string;
  disk_min_free_ratio: number;
  disk_min_free_bytes: number;
}

/** 启动配置包含凭证、目录和监听地址，运行参数另可由数据库覆盖。 */
export interface Settings extends RuntimeSettings {
  app_secret_key: string;
  admin_password: string | null;
  tz: string;
  puid: number;
  pgid: number;
  cors_origins: string[];
  compat_dm_seg_limit: number;
  ops_snapshot_interval: number;
  config_dir: string;
  data_dir: string;
  web_dist_dir: string | null;
  userscript_path: string | null;
  host: string;
  port: number;
  api_docs_enabled: boolean;
  db_path: string;
  backup_dir: string;
  log_dir: string;
  tmp_dir: string;
}

export const RUNTIME_DEFAULTS: RuntimeSettings = {
  poll_interval: 1800,
  download_interval: 600,
  download_concurrency: 1,
  bandwidth_limit: 0,
  quiet_hours: [],
  rate_limit_rps: 0.5,
  public_base_url: '',
  webhook_url: '',
  quality_policy: 'max:1080p',
  codec_preference: ['avc', 'hevc', 'av1'],
  hdr: false,
  extra_audio: false,
  history_danmaku_enabled: true,
  favorite_since: '',
  disk_min_free_ratio: 0.1,
  disk_min_free_bytes: 50 * 1024 ** 3,
};

export const RUNTIME_KEYS = Object.keys(RUNTIME_DEFAULTS) as (keyof RuntimeSettings)[];
const PLACEHOLDERS = new Set([
  '',
  'changeme',
  'change-me',
  'change_me',
  'secret',
  'your-secret-key',
  'your_secret_key',
  'please-change-me',
  'replace-me',
  'example',
  '${app_secret_key}',
]);

function strip(value: string): string {
  // 对齐 Python strip 的空白集合，包含 U+001C～U+001F，不能直接换成 JS trim。
  const whitespace = (character: string) => {
    const code = character.codePointAt(0)!;
    return /\p{White_Space}/u.test(character) || (code >= 28 && code <= 31);
  };
  const characters = Array.from(value);
  let first = 0,
    last = characters.length;

  while (first < last && whitespace(characters[first]!)) first++;
  while (last > first && whitespace(characters[last - 1]!)) last--;

  return characters.slice(first, last).join('');
}

function numeric(value: unknown): number {
  if (value === null || value === undefined || (typeof value === 'string' && !strip(value))) {
    throw new TypeError('expected a number');
  }

  const result = Number(value);
  if (!Number.isFinite(result)) throw new TypeError('expected a finite number');
  return result;
}

function whole(value: unknown): number {
  if (typeof value === 'string' && !/^[+-]?\d+(?:\.0+)?$/.test(strip(value))) {
    throw new TypeError('expected an integer');
  }

  const result = numeric(value);
  if (!Number.isSafeInteger(result)) throw new TypeError('expected an integer');
  return result;
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('expected a string');
  return value;
}

/** 接受布尔值、0/1 和明确的开关字符串，不以字符串是否非空判断真假。 */
export function parseBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 0 || value === 1) return Boolean(value);

  if (typeof value === 'string') {
    const normalized = value.toLowerCase();
    if (['1', 'true', 'on', 'yes', 't', 'y'].includes(normalized)) return true;
    if (['0', 'false', 'off', 'no', 'f', 'n'].includes(normalized)) return false;
  }

  throw new TypeError('expected a boolean');
}

/** 数字按秒处理，带单位文本允许组合；兼容布尔值到 0/1 的转换，范围由字段校验。 */
export function parseDuration(value: unknown): number {
  if (typeof value === 'number') return numeric(value);
  if (typeof value === 'boolean') return Number(value);

  const normalized = strip(String(value)).toLowerCase().replaceAll(' ', '');
  if (/^\d+(?:\.\d+)?$/.test(normalized)) return Number(normalized);

  const pattern = /(\d+(?:\.\d+)?)([smhd])/g;
  // 单位片段必须覆盖整串，不能仅累加匹配部分而忽略夹杂的无效内容。
  if (!normalized || normalized.replace(pattern, '')) throw new TypeError('invalid duration');

  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  return [...normalized.matchAll(pattern)].reduce((sum, match) => sum + Number(match[1]) * units[match[2]!]!, 0);
}

/** 按 1024 进位换算字节，KB 与 KiB 等价，带宽可附加 /s；字段范围另行校验。 */
export function parseSize(value: unknown): number {
  if (typeof value === 'boolean') return Number(value);
  if (typeof value === 'number' && Number.isInteger(value)) return value;

  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?(?:\/s)?$/i.exec(strip(String(value)));
  if (!match) throw new TypeError('invalid size');

  const power = ['', 'k', 'm', 'g', 't'].indexOf(match[2]!.toLowerCase());
  return Math.trunc(Number(match[1]) * 1024 ** power);
}

function timeOfDay(value: unknown): number {
  if (typeof value === 'number' && value >= 0 && value < 86400) return value;

  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(String(value));
  if (!match) throw new TypeError('invalid quiet hours time');

  const hours = Number(match[1]),
    minutes = Number(match[2]),
    seconds = Number(match[3] ?? 0);
  if (hours > 23 || minutes > 59 || seconds >= 60) throw new TypeError('invalid quiet hours time');
  return hours * 3600 + minutes * 60 + seconds;
}

/** 同时接受结构化时间窗和逗号分隔的时分文本，不合并或排序窗口。 */
export function parseQuietHours(value: unknown): QuietWindow[] {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => {
      if (!item || typeof item !== 'object' || !('start' in item) || !('end' in item)) {
        throw new TypeError('invalid quiet hours window');
      }
      return { start: timeOfDay(item.start), end: timeOfDay(item.end) };
    });
  }

  return String(value ?? '')
    .split(',')
    .map(strip)
    .filter(Boolean)
    .map((part) => {
      const match = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(part);
      if (!match) throw new TypeError('invalid quiet hours window');
      return { start: timeOfDay(match[1]), end: timeOfDay(match[2]) };
    });
}

/** 左闭右开的窗口包含判断，支持跨午夜；相等端点返回 false，与 Worker 的全天静默规则不同。 */
export function quietContains(window: QuietWindow, seconds: number): boolean {
  return window.start <= window.end
    ? seconds >= window.start && seconds < window.end
    : seconds >= window.start || seconds < window.end;
}

/** 编码顺序保留为下载偏好，不排序或去重；未知编码拒绝载入。 */
export function parseCodecs(value: unknown): string[] {
  const values: unknown[] = Array.isArray(value) ? value : String(value ?? '').split(',');
  const codecs = values.map((item) => strip(String(item)).toLowerCase()).filter(Boolean);
  if (!codecs.length || codecs.some((item) => !['avc', 'hevc', 'av1'].includes(item))) {
    throw new TypeError('codec preference must be a list of avc, hevc, av1');
  }
  return codecs;
}

/** 仅校验 best 或 max:<上限> 的表达形式，具体清晰度映射由选轨逻辑解释。 */
export function qualityPolicy(value: unknown): string {
  const result = strip(String(value)).toLowerCase();
  if (!/^(best|max:[0-9a-z+]+)$/.test(result)) throw new TypeError('invalid quality policy');
  return result;
}

/** 空串表示不限制；非空值规范为 UTC Z 时间串，非法值抛出 TypeError。 */
export function parseFavoriteSince(value: unknown): string {
  const input = strip(string(value));
  if (!input) return '';
  try {
    return apiTime(parseTime(input))!;
  } catch {
    throw new TypeError(`invalid favorite_since '${input}'`);
  }
}

/** 为缺失字段补默认值后统一校验；任一字段失败即拒绝整套运行参数。 */
export function parseRuntime(input: Record<string, unknown>): RuntimeSettings {
  const value = (key: keyof RuntimeSettings) => (input[key] === undefined ? RUNTIME_DEFAULTS[key] : input[key]);
  const runtime: RuntimeSettings = {
    poll_interval: parseDuration(value('poll_interval')),
    download_interval: parseDuration(value('download_interval')),
    download_concurrency: whole(value('download_concurrency')),
    bandwidth_limit: parseSize(value('bandwidth_limit')),
    quiet_hours: parseQuietHours(value('quiet_hours')),
    rate_limit_rps: numeric(value('rate_limit_rps')),
    public_base_url: strip(string(value('public_base_url'))).replace(/\/+$/, ''),
    webhook_url: string(value('webhook_url')),
    quality_policy: qualityPolicy(value('quality_policy')),
    codec_preference: parseCodecs(value('codec_preference')),
    hdr: parseBoolean(value('hdr')),
    extra_audio: parseBoolean(value('extra_audio')),
    history_danmaku_enabled: parseBoolean(value('history_danmaku_enabled')),
    favorite_since: parseFavoriteSince(value('favorite_since')),
    disk_min_free_ratio: numeric(value('disk_min_free_ratio')),
    disk_min_free_bytes: parseSize(value('disk_min_free_bytes')),
  };

  if (runtime.poll_interval < 600) throw new RangeError('poll_interval must be at least 10 minutes (F-FAV-2)');
  if (runtime.download_interval < 0) throw new RangeError('download_interval must not be negative');
  if (runtime.download_concurrency < 1) throw new RangeError('download_concurrency must be at least 1');
  if (runtime.bandwidth_limit < 0) throw new RangeError('bandwidth_limit must not be negative');
  if (runtime.rate_limit_rps <= 0) throw new RangeError('rate_limit_rps must be positive');
  if (runtime.disk_min_free_ratio < 0 || runtime.disk_min_free_ratio > 1) {
    throw new RangeError('disk_min_free_ratio must be between 0 and 1');
  }
  if (runtime.disk_min_free_bytes < 0) throw new RangeError('disk_min_free_bytes must not be negative');

  return runtime;
}

/** 保留旧接口的文本格式：时长取整秒、静默窗口到分钟、编码按逗号连接。 */
export function serializeRuntime(runtime: RuntimeSettings): JsonObject {
  const formatTime = (seconds: number) =>
    `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}`;

  return {
    ...Object.fromEntries(RUNTIME_KEYS.map((key) => [key, runtime[key]] as const)),
    poll_interval: `${Math.trunc(runtime.poll_interval)}s`,
    download_interval: `${Math.trunc(runtime.download_interval)}s`,
    codec_preference: runtime.codec_preference.join(','),
    quiet_hours: runtime.quiet_hours.map((window) => `${formatTime(window.start)}-${formatTime(window.end)}`).join(','),
  };
}

/** 只读取传入环境，不隐式加载 .env；敏感值不写入校验错误。 */
export function loadSettings(
  env: Record<string, string | undefined> = process.env,
  overrides: Record<string, unknown> = {},
): Settings {
  // 环境变量名归一为小写，显式覆盖项最后合并，便于测试和独立命令注入配置。
  const input: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.entries(env)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key.toLowerCase(), value]),
    ),
    ...overrides,
  };

  const secret = strip(string(input.app_secret_key ?? ''));
  if (PLACEHOLDERS.has(secret.toLowerCase())) throw new Error('APP_SECRET_KEY is missing or uses an example value');
  if (Array.from(secret).length < 16) throw new Error('APP_SECRET_KEY must be at least 16 characters');

  const config = resolve(string(input.config_dir ?? '/config'));
  const data = resolve(string(input.data_dir ?? '/data'));
  const origins = input.cors_origins ?? ['https://www.bilibili.com'];
  const opsInterval = parseDuration(input.ops_snapshot_interval ?? 1800);
  const segmentLimit = whole(input.compat_dm_seg_limit ?? 3000);
  if (opsInterval < 60) throw new RangeError('ops_snapshot_interval must be at least 1 minute');
  if (segmentLimit < 1) throw new RangeError('compat_dm_seg_limit must be at least 1');

  return {
    ...parseRuntime(input),
    app_secret_key: secret,
    admin_password: input.admin_password ? string(input.admin_password) : null,
    tz: string(input.tz ?? 'Asia/Shanghai'),
    puid: whole(input.puid ?? 1000),
    pgid: whole(input.pgid ?? 1000),
    cors_origins: (Array.isArray(origins) ? (origins as unknown[]) : String(origins).split(','))
      .map((origin) => strip(String(origin)).replace(/\/+$/, ''))
      .filter(Boolean),
    compat_dm_seg_limit: segmentLimit,
    ops_snapshot_interval: opsInterval,
    config_dir: config,
    data_dir: data,
    web_dist_dir: input.web_dist_dir ? resolve(string(input.web_dist_dir)) : null,
    userscript_path: input.userscript_path ? resolve(string(input.userscript_path)) : null,
    host: string(input.host ?? '0.0.0.0'),
    port: whole(input.port ?? 8686),
    api_docs_enabled:
      input.api_docs_enabled !== undefined && input.api_docs_enabled !== ''
        ? parseBoolean(input.api_docs_enabled)
        : strip(string(input.node_env ?? 'development')).toLowerCase() !== 'production',
    db_path: join(config, 'app.db'),
    backup_dir: join(config, 'backups'),
    log_dir: join(config, 'logs'),
    tmp_dir: join(data, 'tmp'),
  };
}
