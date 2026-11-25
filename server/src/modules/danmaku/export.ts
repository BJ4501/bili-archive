import type { SqlRow } from '../../infrastructure/database/database.js';
import { integer, number, text } from '../../shared/json.js';
import { roundEven } from '../../shared/numbers.js';
import { epoch, optionalTime } from '../../shared/time.js';
import { isBlocked, keepByDensity, parseRules } from './filter.js';

const xmlText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// 属性中的换行和制表符使用字符引用，避免 XML 解析时被归一为空格。
function quote(value: string): string {
  const escaped = xmlText(value).replaceAll('\n', '&#10;').replaceAll('\r', '&#13;').replaceAll('\t', '&#9;');
  return escaped.includes('"') && !escaped.includes("'") ? `'${escaped}'` : `"${escaped.replaceAll('"', '&quot;')}"`;
}

/** 导出 B 站 XML 形状；正文作为文本转义，低位控制字符只保留 XML 允许的空白。 */
export function toXml(cid: bigint, rows: SqlRow[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<i>',
    '<chatserver>chat.bilibili.com</chatserver>',
    `<chatid>${cid}</chatid>`,
    '<mission>0</mission>',
    `<maxlimit>${Math.max(1, rows.length)}</maxlimit>`,
    '<state>0</state>',
    '<real_name>0</real_name>',
    '<source>k-v</source>',
  ];
  for (const row of rows) {
    const fields = [
      (number(row.progress_ms) / 1000).toFixed(5),
      row.mode,
      row.fontsize,
      row.color,
      row.ctime ? Math.trunc(epoch(optionalTime(row.ctime)!)) : 0,
      row.pool,
      row.mid_hash || '',
      row.dmid,
      row.weight,
    ];
    const content = [...text(row.content)]
      .filter((char) => char.codePointAt(0)! >= 32 || ['\t', '\n', '\r'].includes(char))
      .join('');
    lines.push(`<d p=${quote(fields.join(','))}>${xmlText(content)}</d>`);
  }

  return [...lines, '</i>', ''].join('\n');
}

/** 离线 ASS 布局参数；alpha 使用 ASS 的透明度编码，area 为可用高度比例。 */
export interface AssStyle {
  width: number;
  height: number;
  font: string;
  scale: number;
  scroll_seconds: number;
  fixed_seconds: number;
  alpha: number;
  area: number;
}

const DEFAULT_STYLE: AssStyle = {
  width: 1920,
  height: 1080,
  font: 'Microsoft YaHei',
  scale: 1.8,
  scroll_seconds: 8,
  fixed_seconds: 4,
  alpha: 48,
  area: 1,
};

/** 与网页播放器一致的筛选条件；kinds 对应滚动、顶端、底端三类开关。 */
export interface AssFilter {
  kinds: Record<DanmakuKind, boolean>;
  density: number;
  blocked: string[];
}

/** 播放器显示偏好；opacity、area、font_scale 均为小数比例。 */
export interface AssOptions {
  width: number;
  height: number;
  opacity: number;
  area: number;
  font_scale: number;
}

type DanmakuKind = 'scroll' | 'top' | 'bottom';

const kindOf = (mode: number): DanmakuKind | null =>
  mode === 4 ? 'bottom' : mode === 5 ? 'top' : [1, 2, 3, 6].includes(mode) ? 'scroll' : null;

/** 字号按视频高度相对 1080p 缩放，默认参数在 1080p 下与 DEFAULT_STYLE 相同。 */
export function assStyle(options: AssOptions): AssStyle {
  return {
    ...DEFAULT_STYLE,
    width: options.width,
    height: options.height,
    scale: (DEFAULT_STYLE.scale * options.height * options.font_scale) / DEFAULT_STYLE.height,
    alpha: Math.min(255, Math.max(0, roundEven((1 - options.opacity) * 255))),
    area: options.area,
  };
}

const hex = (value: number) => value.toString(16).toUpperCase().padStart(2, '0');

function assTime(seconds: number): string {
  const total = Math.max(0, roundEven(seconds * 100)),
    centis = total % 100,
    rest = Math.floor(total / 100);
  return `${Math.floor(rest / 3600)}:${String(Math.floor(rest / 60) % 60).padStart(2, '0')}:${String(rest % 60).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function header(style: AssStyle): string[] {
  const size = roundEven(25 * style.scale),
    alpha = hex(style.alpha);
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${style.width}`,
    `PlayResY: ${style.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Danmaku,${style.font},${size},&H${alpha}FFFFFF,&H${alpha}FFFFFF,&H${alpha}000000,&H${alpha}000000,0,0,0,0,100,100,0,0,1,1.5,0,7,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
}

/** ASS 仅渲染滚动、顶端、底端弹幕；轨道拥挤时丢弃渲染项，不删除归档记录。 */
export function toAss(rows: SqlRow[], style: AssStyle = DEFAULT_STYLE, filter?: AssFilter): string {
  const rowHeight = roundEven(25 * style.scale) + 4,
    count = Math.max(1, Math.floor(Math.trunc(style.height * style.area) / rowHeight));
  const scroll = Array<number>(count).fill(0),
    top = [...scroll],
    bottom = [...scroll],
    lines = header(style);
  const take = (lanes: number[], start: number, until: number) => {
    const row = lanes.findIndex((free) => free <= start);
    if (row >= 0) lanes[row] = until;
    return row;
  };

  const rules = parseRules(filter?.blocked ?? []);
  const shown = (dm: SqlRow) => {
    if (!filter) return true;
    const kind = kindOf(number(dm.mode));
    return (
      kind !== null &&
      filter.kinds[kind] &&
      keepByDensity(String(dm.dmid), filter.density) &&
      !isBlocked(text(dm.content), rules)
    );
  };

  const sorted = rows
    .filter(shown)
    .sort(
      (a, b) =>
        number(a.progress_ms) - number(b.progress_ms) ||
        (integer(a.dmid) < integer(b.dmid) ? -1 : integer(a.dmid) > integer(b.dmid) ? 1 : 0),
    );
  for (const dm of sorted) {
    const size = number(dm.fontsize) * style.scale,
      start = number(dm.progress_ms) / 1000,
      content = text(dm.content),
      mode = number(dm.mode);
    // 无字体栅格测量，ASCII 按半字宽、其余按全字宽估算轨道占用时间。
    const width = [...content].reduce((sum, char) => sum + (char.codePointAt(0)! > 127 ? size : size / 2), 0);
    // ASS 颜色使用 BGR 顺序，与原始 RGB 整数相反。
    const rgb = number(dm.color),
      color = rgb === 0xffffff ? '' : `\\c&H${hex(rgb & 255)}${hex((rgb >> 8) & 255)}${hex((rgb >> 16) & 255)}`;
    let end: number, tags: string;
    if ([1, 2, 3, 6].includes(mode)) {
      end = start + style.scroll_seconds;
      // 滚动轨道在整条弹幕入场后即可复用，固定轨道则等展示结束后再释放。
      const row = take(scroll, start, start + (style.scroll_seconds * width) / (style.width + width));
      if (row < 0) continue;
      const y = row * rowHeight;
      tags = `\\move(${style.width},${y},${-roundEven(width)},${y})`;
    } else if (mode === 4 || mode === 5) {
      end = start + style.fixed_seconds;
      const row = take(mode === 5 ? top : bottom, start, end);
      if (row < 0) continue;
      const y = mode === 4 ? style.height - rowHeight - row * rowHeight : row * rowHeight;
      tags = `\\an8\\pos(${Math.floor(style.width / 2)},${y})`;
    } else continue;

    if (Math.abs(size - 25 * style.scale) > 0.5) tags += `\\fs${roundEven(size)}`;
    const escaped = content
      .replaceAll('\\', '\\\\')
      .replaceAll('{', '\\{')
      .replaceAll('}', '\\}')
      .replaceAll('\r', '')
      .replaceAll('\n', '\\N');
    lines.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Danmaku,,0,0,0,,{${tags}${color}}${escaped}`);
  }

  return lines.join('\n') + '\n';
}
