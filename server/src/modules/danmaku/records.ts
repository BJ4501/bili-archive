import { SaxesParser } from 'saxes';
import { decodeSegment } from '../../integrations/bilibili/danmaku.js';
import { array, integer, number, object, text } from '../../shared/json.js';
import { fromEpoch } from '../../shared/time.js';
import { roundEven } from '../../shared/numbers.js';

export type DanmakuSource = 'seg' | 'xml' | 'history';

/** 播放偏移统一为毫秒，dmid 保留 bigint，ctime 为带时区的创建时间。 */
export interface DanmakuRecord {
  dmid: bigint;
  progress_ms: number;
  mode: number;
  fontsize: number;
  color: number;
  ctime: string | null;
  mid_hash: string | null;
  content: string;
  pool: number;
  weight: number;
  attr: number;
}

const timestamp = (value: unknown) => {
  const seconds = Math.trunc(number(value));
  return seconds > 0 ? fromEpoch(seconds) : null;
};

/** 提取 protobuf 展示字段；数值 ID 为零时尝试 idStr，不将大整数经过 Number。 */
export function fromSegment(content: Buffer): DanmakuRecord[] {
  if (!content.length) return [];

  return array(decodeSegment(content).elems).flatMap((value) => {
    const elem = object(value),
      id = integer(elem.id);
    if (id === 0n && !elem.idStr) return [];

    return [
      {
        dmid: id || integer(elem.idStr),
        progress_ms: number(elem.progress),
        mode: number(elem.mode) || 1,
        fontsize: number(elem.fontsize) || 25,
        color: number(elem.color),
        ctime: timestamp(elem.ctime),
        mid_hash: text(elem.midHash) || null,
        content: text(elem.content),
        pool: number(elem.pool),
        weight: number(elem.weight),
        attr: number(elem.attr),
      },
    ];
  });
}

/** SAX 解码只取 d 的直接首段文本，与旧 XML 解析一致；不解析外部实体。 */
export function fromXml(content: Buffer): DanmakuRecord[] {
  const entries: { p: string; text: string; sealed: boolean }[] = [],
    stack: ((typeof entries)[number] | null)[] = [];
  const parser = new SaxesParser({ xmlns: false });
  parser.on('error', (error) => {
    throw new SyntaxError(error.message);
  });
  parser.on('opentag', (tag) => {
    const parent = stack.at(-1);
    // 遇到子元素后封住父段，保持旧 Element.text 语义，不把后续尾部文本拼入正文。
    if (parent) parent.sealed = true;
    const entry = tag.name === 'd' ? { p: text(tag.attributes.p), text: '', sealed: false } : null;
    if (entry) entries.push(entry);
    stack.push(entry);
  });

  const append = (value: string) => {
    const entry = stack.at(-1);
    if (entry && !entry.sealed) entry.text += value;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    stack.pop();
  });

  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    throw new SyntaxError('invalid XML UTF-8');
  }
  parser.write(xml).close();

  return entries.flatMap((entry) => {
    const parts = entry.p.split(',');
    if (parts.length < 8 || !/^\d+$/.test(parts[7]!)) return [];

    return [
      {
        dmid: integer(parts[7]),
        progress_ms: roundEven(number(parts[0]) * 1000),
        mode: number(parts[1]),
        fontsize: number(parts[2]),
        color: number(parts[3]),
        ctime: timestamp(parts[4]),
        pool: number(parts[5]),
        mid_hash: parts[6] || null,
        content: entry.text,
        weight: parts[8] && /^-*\d+$/.test(parts[8]) ? number(parts[8]) : 0,
        attr: 0,
      },
    ];
  });
}
