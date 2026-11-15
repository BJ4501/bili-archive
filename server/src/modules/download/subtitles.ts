import { exists, type Storage } from '../../infrastructure/storage/storage.js';
import { API, type BiliClient } from '../../integrations/bilibili/client.js';
import { BiliApiError, TransportError } from '../../integrations/bilibili/errors.js';
import { array, number, object, optionalObject, parseJson, text, type JsonObject } from '../../shared/json.js';
import { roundEven } from '../../shared/numbers.js';

/** 语言标记进入文件名，不安全字符替换为下划线，空字符串使用 und。 */
export const safeLanguage = (language: string): string => language.replace(/[^A-Za-z0-9_-]/g, '_') || 'und';

function timestamp(seconds: number): string {
  const total = Math.max(0, roundEven(seconds * 1000)),
    millis = total % 1000,
    rest = Math.floor(total / 1000);
  return `${String(Math.floor(rest / 3600)).padStart(2, '0')}:${String(Math.floor(rest / 60) % 60).padStart(2, '0')}:${String(rest % 60).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/** 将 BCC 转为纯文本 WebVTT；cue 内容转义，空行不能提前结束 cue。 */
export function bccToVtt(bcc: JsonObject): string {
  const lines = ['WEBVTT', ''];
  array(bcc.body).forEach((value, index) => {
    const cue = object(value),
      content = text(cue.content).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    lines.push(
      String(index + 1),
      `${timestamp(number(cue.from))} --> ${timestamp(number(cue.to))}`,
      content
        .split(/\r\n|\r|\n/)
        .filter((line) => line.trim())
        .join('\n') || ' ',
      '',
    );
  });
  return lines.join('\n');
}

function parseTimestamp(value: string): number {
  const parts = value.trim().replace(',', '.').split(':').map(Number).reverse();
  return Math.round(parts.reduce((sum, part, index) => sum + part * 60 ** index, 0) * 1000) / 1000;
}

/** 还原 cue 的时间和文字，不保留 WebVTT 布局设置，BCC 样式使用固定兼容值。 */
export function vttToBcc(vtt: string, language: string): JsonObject {
  const body: JsonObject[] = [];
  for (const block of vtt.replace(/^\uFEFF/, '').split(/\r?\n\s*\r?\n/)) {
    const lines = block.trim().split(/\r?\n/),
      index = lines.findIndex((line) => line.includes('-->'));
    if (index < 0) continue;

    const [start, tail] = lines[index]!.split('-->');
    body.push({
      from: parseTimestamp(start!),
      to: parseTimestamp(tail!.trim().split(/\s+/)[0]!),
      sid: body.length + 1,
      location: 2,
      content: lines
        .slice(index + 1)
        .join('\n')
        .trim()
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&'),
      music: 0,
    });
  }

  return {
    font_size: 0.4,
    font_color: '#FFFFFF',
    background_alpha: 0.5,
    background_color: '#9C27B0',
    Stroke: 'none',
    lang: language,
    version: 'v1.7.0.4',
    body,
  };
}

/** 字幕查询或单语种下载的可预期失败跳过，取消和本地写入失败仍向调用方抛出。 */
export async function fetchSubtitles(
  client: BiliClient,
  storage: Storage,
  aid: bigint,
  bvid: string,
  cid: bigint,
  priority: number,
  signal?: AbortSignal,
): Promise<string[]> {
  let info: JsonObject;
  try {
    info = optionalObject(
      await client.get(`${API}/x/player/wbi/v2`, { params: { aid, cid }, priority, signed: true, signal }),
    );
  } catch (error) {
    if (!(error instanceof BiliApiError || error instanceof TransportError)) throw error;
    client.logger.info({ bvid, cid, error: error.message }, 'subtitles unavailable');
    return [];
  }

  const saved: string[] = [];
  for (const value of array(optionalObject(info.subtitle).subtitles)) {
    const subtitle = object(value);
    if (!subtitle.subtitle_url) continue;
    const language = safeLanguage(text(subtitle.lan)),
      url = text(subtitle.subtitle_url)
        .replace(/^\/\//, 'https://')
        .replace(/^http:\/\//, 'https://');
    const path = storage.subtitlePath(bvid, cid, language, 'bcc.json');
    if (await exists(path)) {
      saved.push(language);
      continue;
    }

    let raw: Buffer, bcc: JsonObject;
    try {
      const response = await client.cdn(url, { signal });
      if (response.status !== 200) {
        await response.body.dump();
        throw new TransportError(`subtitle HTTP ${response.status}`);
      }
      raw = await response.buffer();
      bcc = object(parseJson(raw.toString('utf8')));
    } catch (error) {
      if (signal?.aborted) throw error;
      if (
        !(error instanceof SyntaxError || error instanceof TypeError || error instanceof TransportError) &&
        !(error as NodeJS.ErrnoException).code?.startsWith('UND_ERR')
      )
        throw error;
      client.logger.info(
        { bvid, cid, language, error: error instanceof Error ? error.name : 'request failed' },
        'subtitle unavailable',
      );
      continue;
    }

    // BCC 文件作为完成标记，先写 VTT，避免重试因原文已存在而漏生成浏览器字幕。
    await storage.writeBytes(storage.subtitlePath(bvid, cid, language, 'vtt'), bccToVtt(bcc));
    await storage.writeBytes(path, raw);
    saved.push(language);
  }

  return saved;
}
