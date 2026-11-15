import type { DanmakuKind } from './layout';

export type BlockRule = { kind: 'text'; value: string } | { kind: 'regex'; pattern: RegExp };

const REGEX_RULE = /^\/(.+)\/([a-z]*)$/;

export function parseRule(line: string): BlockRule | null {
  const text = line.trim();
  if (!text) return null;
  const match = REGEX_RULE.exec(text);
  if (match) {
    try {
      return { kind: 'regex', pattern: new RegExp(match[1]!, match[2]!.replace(/[gy]/g, '')) };
    } catch {
      return null;
    }
  }
  return { kind: 'text', value: text.toLowerCase() };
}

export const parseRules = (lines: string[]): BlockRule[] =>
  lines.map(parseRule).filter((r): r is BlockRule => r !== null);

export function isBlocked(text: string, rules: BlockRule[]): boolean {
  const lower = text.toLowerCase();
  return rules.some((rule) => (rule.kind === 'text' ? lower.includes(rule.value) : rule.pattern.test(text)));
}

export function danmakuKind(mode: number): DanmakuKind | null {
  if (mode === 4) return 'bottom';
  if (mode === 5) return 'top';
  return [1, 2, 3, 6].includes(mode) ? 'scroll' : null;
}

function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function keepByDensity(dmid: string, density: number): boolean {
  if (density >= 1) return true;
  if (density <= 0) return false;
  return hash(dmid) % 1000 < density * 1000;
}

export const colorHex = (color: number): string => `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
