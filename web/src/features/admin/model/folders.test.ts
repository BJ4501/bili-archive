import { describe, expect, it } from 'vitest';
import {
  UNBOUNDED_SINCE,
  describeScopeChange,
  effectiveSinceForDraft,
  formatFolderScope,
  initialSinceDraft,
  parseFolderId,
  oneMonthAgoLocal,
  resolveSince,
} from './folders';

describe('folder scope model', () => {
  const now = new Date('2026-12-05T12:30:00Z');

  it('defaults to custom one month ago when enabling without a global since', () => {
    const draft = initialSinceDraft(null, null, 'enable', now);
    expect(draft.mode).toBe('custom');
    expect(draft.custom).toBe(oneMonthAgoLocal(now));
  });

  it('defaults to inherit when enabling with a global since', () => {
    const draft = initialSinceDraft(null, '2026-11-01T00:00:00Z', 'enable', now);
    expect(draft.mode).toBe('inherit');
  });

  it('preserves existing folder overrides when editing', () => {
    expect(initialSinceDraft({ since: null }, null, 'edit', now).mode).toBe('inherit');
    expect(initialSinceDraft({ since: UNBOUNDED_SINCE }, '2026-11-01T00:00:00Z', 'edit', now).mode).toBe('unbounded');
    const custom = initialSinceDraft({ since: '2026-10-15T08:00:00Z' }, null, 'edit', now);
    expect(custom.mode).toBe('custom');
    expect(custom.custom).not.toBe('');
  });

  it('resolves draft modes to API values', () => {
    expect(resolveSince({ mode: 'inherit', custom: '' })).toEqual({ ok: true, value: null });
    expect(resolveSince({ mode: 'unbounded', custom: '' })).toEqual({ ok: true, value: UNBOUNDED_SINCE });
    expect(resolveSince({ mode: 'custom', custom: '' })).toEqual({ ok: false, error: '请选择起始时间' });
    const parsed = resolveSince({ mode: 'custom', custom: '2026-11-05T10:00' });
    expect(parsed.ok).toBe(true);
  });

  it('describes expansion and narrowing scope hints', () => {
    expect(describeScopeChange('2026-11-01T00:00:00Z', '2026-10-01T00:00:00Z')).toContain('补充归档');
    expect(describeScopeChange('2026-11-01T00:00:00Z', null)).toContain('之前收藏');
    expect(describeScopeChange('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z')).toContain('不会删除');
    expect(describeScopeChange('2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')).toBeNull();
  });

  it('formats folder scope and computes effective draft since', () => {
    expect(formatFolderScope({ since: null, effective_since: null })).toBe('不限制（跟随全局）');
    expect(formatFolderScope({ since: UNBOUNDED_SINCE, effective_since: null })).toBe('不限制');
    expect(formatFolderScope({ since: null, effective_since: '2026-11-01T00:00:00Z' })).toContain('（跟随全局）');
    expect(effectiveSinceForDraft({ mode: 'inherit', custom: '' }, '2026-11-01T00:00:00Z')).toBe(
      '2026-11-01T00:00:00Z',
    );
    expect(effectiveSinceForDraft({ mode: 'unbounded', custom: '' }, '2026-11-01T00:00:00Z')).toBeNull();
  });
});

describe('folder id', () => {
  it('accepts IDs and folder URLs without treating user IDs as folders', () => {
    for (const value of [
      '1234',
      'https://space.bilibili.com/56/favlist?fid=1234&ftype=create',
      'https://www.bilibili.com/medialist/detail/ml1234',
      'https://www.bilibili.com/list/ml1234',
    ])
      expect(parseFolderId(value)).toBe(1234);
    for (const value of [
      '0',
      '-1',
      'abc',
      '9007199254740993',
      'https://space.bilibili.com/1234',
      'https://fakebilibili.com/?fid=1234',
    ])
      expect(parseFolderId(value)).toBeNull();
  });
});
