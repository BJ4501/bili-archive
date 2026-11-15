import { mkdir } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import pino from 'pino';
import { createStream } from 'rotating-file-stream';
import { systemClock, type Clock } from '../../shared/time.js';

const KEYS = [
  'SESSDATA',
  'bili_jct',
  'DedeUserID__ckMd5',
  'DedeUserID',
  'sid',
  'refresh_token',
  'refresh_csrf',
  'csrf',
  'qrcode_key',
  'bili_ticket',
  'buvid3',
  'buvid4',
  '_uuid',
  'access_key',
  'password',
  'token',
  'sig',
  'authorization',
  'app_secret_key',
];
const sensitive = new Set(KEYS.map((key) => key.toLowerCase()));
// 只匹配独立敏感键及其赋值，长键优先，避免误匹配普通标识符中的片段。
const pattern = new RegExp(
  `(?<![A-Za-z0-9_])(${KEYS.sort((a, b) => b.length - a.length).join('|')})(\\s*=\\s*|["']?\\s*:\\s*["']?)([^;&\\s"',}]+)`,
  'gi',
);

/** Authorization 的方案与凭证之间有空格，需先整体遮罩，不能按普通键值截断。 */
export function redact(text: string): string {
  return text
    .replace(
      /(?<![A-Za-z0-9_])(authorization)(\s*=\s*["']?|["']?\s*:\s*["']?)(?:Bearer|Basic)\s+[^;&\s"',}]+/gi,
      '$1$2***',
    )
    .replace(pattern, '$1$2***');
}

function safeValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redact(value);
  if (!value || typeof value !== 'object') return value;
  // 异常和结构化字段可能循环引用，记录已见对象以结束递归。
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) return safeValue(pino.stdSerializers.err(value), seen);
  if (Array.isArray(value)) return value.map((entry) => safeValue(entry, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      sensitive.has(key.toLowerCase()) ? '***' : safeValue(entry, seen),
    ]),
  );
}

/** 统一脱敏消息、结构字段和异常；JSON 日志按日轮转，格式可由旧管理端读取。 */
export async function createLogger(directory: string, options: { stdout?: boolean; clock?: Clock } = {}) {
  await mkdir(directory, { recursive: true });
  // 午夜轮转时间减去一毫秒，使归档文件名归属刚结束的 UTC 日期。
  const stream = createStream(
    (time, index) =>
      time instanceof Date
        ? `app.log.${new Date(time.getTime() - 1).toISOString().slice(0, 10)}${index && index > 1 ? `.${index}` : ''}`
        : 'app.log',
    {
      path: directory,
      interval: '1d',
      intervalBoundary: true,
      intervalUTC: true,
      maxFiles: 14,
      history: '.rotation-history',
      teeToStdout: options.stdout ?? true,
    },
  );

  const logger = pino(
    {
      level: 'info',
      base: { logger: 'bili_archive' },
      messageKey: 'message',
      timestamp: () => `,"ts":"${(options.clock ?? systemClock).now()}"`,
      formatters: {
        level: (label) => ({
          level: label === 'warn' ? 'WARNING' : label === 'fatal' ? 'CRITICAL' : label.toUpperCase(),
        }),
        log: (value) => {
          const { err, ...extra } = Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [
              key,
              sensitive.has(key.toLowerCase()) ? '***' : safeValue(entry),
            ]),
          );
          return {
            ...(Object.keys(extra).length ? { extra } : {}),
            ...(err ? { exc: typeof err === 'object' && 'stack' in err ? err.stack : String(err) } : {}),
          };
        },
      },
      serializers: { err: (value: unknown) => value, message: redact },
    },
    stream,
  );

  return {
    logger,
    close: async () => {
      stream.end();
      await finished(stream);
    },
  };
}
