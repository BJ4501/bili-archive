import { describe, expect, it } from 'vitest';
import { localToIso } from '@/shared/lib/format';
import { toLocalInput } from './subscriptions';

describe('subscription start time input', () => {
  it('round-trips minute precision through the local datetime control', () => {
    const local = toLocalInput(new Date(2026, 10, 5, 8, 7, 59));
    expect(local).toBe('2026-11-05T08:07');
    expect(toLocalInput(localToIso(local)!)).toBe(local);
  });

  it('leaves missing or invalid values empty', () => {
    expect(toLocalInput(null)).toBe('');
    expect(toLocalInput('not a date')).toBe('');
  });
});
