import type { DanmakuKind } from './layout';

/** 普通词按小写子串匹配，正则保留自身的匹配语义。 */
export type BlockRule = { kind: 'text'; value: string } | { kind: 'regex'; pattern: RegExp };

const REGEX_RULE = /^\/(.+)\/([a-z]*)$/;

/** /表达式/标志 解析为正则；空行或无效正则忽略，不退回普通关键词。 */
export function parseRule(line: string): BlockRule | null {
  const text = line.trim();
  if (!text) return null;

  const match = REGEX_RULE.exec(text);
  if (match) {
    try {
      // g 和 y 会让 test 修改 lastIndex，移除它们以保证连续弹幕匹配结果稳定。
      return { kind: 'regex', pattern: new RegExp(match[1]!, match[2]!.replace(/[gy]/g, '')) };
    } catch {
      return null;
    }
  }

  return { kind: 'text', value: text.toLowerCase() };
}

export const parseRules = (lines: string[]): BlockRule[] =>
  lines.map(parseRule).filter((r): r is BlockRule => r !== null);

/** 任一规则命中即屏蔽；普通关键词不区分大小写，正则由自身标志控制。 */
export function isBlocked(text: string, rules: BlockRule[]): boolean {
  const lower = text.toLowerCase();
  return rules.some((rule) => (rule.kind === 'text' ? lower.includes(rule.value) : rule.pattern.test(text)));
}

/** 当前布局将 1、2、3、6 统一作滚动处理，4、5 固定显示，其他模式不渲染。 */
export function danmakuKind(mode: number): DanmakuKind | null {
  if (mode === 4) return 'bottom';
  if (mode === 5) return 'top';
  return [1, 2, 3, 6].includes(mode) ? 'scroll' : null;
}

function hash(value: string): number {
  // FNV-1a 式 32 位散列让同一弹幕 ID 在重播和跳转后仍落入相同分桶。
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }

  // 转为无符号值，避免取模得到负数而破坏密度比例。
  return h >>> 0;
}

/** 按 ID 稳定抽样；提高密度只增加条目，不随机替换原先保留的弹幕。 */
export function keepByDensity(dmid: string, density: number): boolean {
  if (density >= 1) return true;
  if (density <= 0) return false;

  return hash(dmid) % 1000 < density * 1000;
}

/** 仅保留低 24 位 RGB，补齐前导零以生成合法的六位 CSS 颜色。 */
export const colorHex = (color: number): string => `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
