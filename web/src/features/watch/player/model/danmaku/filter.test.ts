import { describe, expect, it } from 'vitest';
import { colorHex, danmakuKind, isBlocked, keepByDensity, parseRule, parseRules } from './filter';

describe('block rules', () => {
  it('parses plain words and /regex/flags, skipping blanks and invalid patterns', () => {
    expect(parseRule('  广告 ')).toEqual({ kind: 'text', value: '广告' });
    expect(parseRule('/^a+$/gi')).toMatchObject({ kind: 'regex' });
    expect((parseRule('/^a+$/gi') as { pattern: RegExp }).pattern.flags).toBe('i');
    expect(parseRule('/(/')).toBeNull();
    expect(parseRule('   ')).toBeNull();
    expect(parseRule('/')).toEqual({ kind: 'text', value: '/' });
    expect(parseRules(['a', '', '/[/', '/b/'])).toHaveLength(2);
  });

  it('matches words case-insensitively and regexes as written', () => {
    const rules = parseRules(['AD', '/^\\d{3,}$/']);
    expect(isBlocked('buy ad now', rules)).toBe(true);
    expect(isBlocked('6666', rules)).toBe(true);
    expect(isBlocked('66', rules)).toBe(false);
    expect(isBlocked('anything', [])).toBe(false);
    const sticky = parseRules(['/x/g']);
    expect([isBlocked('x', sticky), isBlocked('x', sticky)]).toEqual([true, true]);
  });
});

describe('density sampling', () => {
  it('is deterministic and keeps roughly the requested share', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => String(10_000 + i));
    const kept = ids.filter((id) => keepByDensity(id, 0.3));
    expect(kept.length / ids.length).toBeGreaterThan(0.25);
    expect(kept.length / ids.length).toBeLessThan(0.35);
    expect(ids.filter((id) => keepByDensity(id, 0.3))).toEqual(kept);
    expect(ids.every((id) => keepByDensity(id, 1))).toBe(true);
    expect(ids.some((id) => keepByDensity(id, 0))).toBe(false);
    expect(kept.every((id) => keepByDensity(id, 0.6))).toBe(true);
  });
});

describe('modes and colors', () => {
  it('maps bilibili modes to kinds', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(danmakuKind)).toEqual([
      'scroll',
      'scroll',
      'scroll',
      'bottom',
      'top',
      'scroll',
      null,
      null,
    ]);
  });

  it('formats colors as hex', () => {
    expect(colorHex(0xff0000)).toBe('#ff0000');
    expect(colorHex(0xff)).toBe('#0000ff');
  });
});
