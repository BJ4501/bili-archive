import { describe, expect, it } from 'vitest';
import { avatarInitial, commentCoverage, commentSegments } from './comments';

describe('commentSegments', () => {
  it('splits known emotes out as text segments', () => {
    expect(commentSegments('好[doge]耶[笑哭][未知]', { '[doge]': 'https://x/1.png', '[笑哭]': '' })).toEqual([
      { text: '好', emote: false },
      { text: '[doge]', emote: true },
      { text: '耶', emote: false },
      { text: '[笑哭]', emote: true },
      { text: '[未知]', emote: false },
    ]);
  });

  it('keeps plain content and markup as text', () => {
    expect(commentSegments('<img src=x>', {})).toEqual([{ text: '<img src=x>', emote: false }]);
    expect(commentSegments('', {})).toEqual([]);
    expect(commentSegments('constructor', { '[a.b]': '' })).toEqual([{ text: 'constructor', emote: false }]);
  });

  it('uses the first character for avatar placeholders', () => {
    expect(avatarInitial(' 路人甲')).toBe('路');
    expect(avatarInitial('')).toBe('?');
  });
});

describe('commentCoverage', () => {
  it('keeps the logged-out gap apart from the full walk page cap', () => {
    expect(commentCoverage({ partial: false, full_capped: false })).toEqual([]);
    expect(commentCoverage({ partial: true, full_capped: false })).toEqual(['不完整']);
    expect(commentCoverage({ partial: false, full_capped: true })).toEqual(['全量未翻完（达页上限）']);
    expect(commentCoverage({ partial: true, full_capped: true })).toEqual(['不完整', '全量未翻完（达页上限）']);
  });
});
