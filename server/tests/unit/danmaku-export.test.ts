import { describe, expect, it } from 'vitest';
import type { SqlRow } from '../../src/infrastructure/database/database.js';
import { assStyle, toAss, type AssFilter } from '../../src/modules/danmaku/export.js';
import { keepByDensity } from '../../src/modules/danmaku/filter.js';

const row = (dmid: number, mode: number, content: string, progress = dmid * 1000): SqlRow => ({
  dmid: BigInt(dmid),
  progress_ms: progress,
  mode,
  fontsize: 25,
  color: 0xffffff,
  content,
});
const rows = [row(1, 1, '滚动'), row(2, 5, '顶端'), row(3, 4, '底端'), row(4, 1, 'Spam here'), row(5, 7, '高级')];
const all: AssFilter = { kinds: { scroll: true, top: true, bottom: true }, density: 1, blocked: [] };
const dialogues = (ass: string) => ass.split('\n').filter((line) => line.startsWith('Dialogue:'));

describe('ASS export with player settings', () => {
  it('keeps the legacy output when default settings are used at 1080p', () => {
    const style = assStyle({ width: 1920, height: 1080, opacity: 1 - 48 / 255, area: 1, font_scale: 1 });
    expect(toAss(rows, style, all)).toBe(toAss(rows));
  });

  it('maps resolution, font scale, opacity, and area to the style', () => {
    const style = assStyle({ width: 1280, height: 720, opacity: 0.5, area: 0.5, font_scale: 2 });
    expect(style).toMatchObject({ width: 1280, height: 720, scale: 2.4, alpha: 128, area: 0.5 });
    const ass = toAss(rows, style, all);
    expect(ass).toContain('PlayResX: 1280');
    expect(ass).toContain('Style: Danmaku,Microsoft YaHei,60,&H80FFFFFF');
  });

  it('applies kind switches and block rules like the web player', () => {
    const text = (filter: AssFilter) => dialogues(toAss(rows, undefined, filter)).map((line) => line.split('}')[1]);
    expect(text({ ...all, kinds: { scroll: false, top: true, bottom: false } })).toEqual(['顶端']);
    expect(text({ ...all, blocked: ['spam', '/^顶/', '/[/'] })).toEqual(['滚动', '底端']);
  });

  it('samples by density with the same buckets as the web player', () => {
    // 期望值由 web 端 keepByDensity 计算，两边散列不一致时此处失败。
    const expected: [string, boolean][] = [
      ['1', true],
      ['42', true],
      ['9007199254740996', true],
      ['123456789012345678', false],
      ['2024', false],
      ['99999', false],
    ];
    expect(expected.map(([id]) => [id, keepByDensity(id, 0.5)])).toEqual(expected);
    expect(dialogues(toAss(rows, undefined, { ...all, density: 0 }))).toHaveLength(0);
  });
});
