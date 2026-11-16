import { describe, expect, it } from 'vitest';
import { tagNames } from './tags';

describe('tagNames', () => {
  it('reads Bilibili tag objects and legacy strings without changing their order', () => {
    const tags = [
      { tag_id: 1, tag_name: '科普', cover: '', content: '标签说明' },
      '旧版标签',
      { tag_id: 2, tag_name: '科普' },
    ];
    expect(tagNames(tags)).toEqual(['科普', '旧版标签', '科普']);
    expect(tags[0]).toEqual({ tag_id: 1, tag_name: '科普', cover: '', content: '标签说明' });
  });

  it('omits missing or unusable tag names', () => {
    for (const tags of [null, undefined, [], {}]) expect(tagNames(tags)).toEqual([]);
    expect(tagNames([null, {}, { tag_name: null }, { tag_name: 42 }, '', ' ', { tag_name: '正常标签' }])).toEqual([
      '正常标签',
    ]);
  });

  it('leaves tag text unchanged for React to escape', () => {
    const name = '<img src=x onerror=window.__xss=1>';
    expect(tagNames([{ tag_name: name }, name])).toEqual([name, name]);
  });
});
