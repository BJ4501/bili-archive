import { describe, expect, it } from 'vitest';
import { parseStartTime } from './links';

describe('parseStartTime', () => {
  it('accepts non-negative seconds', () => {
    expect(parseStartTime('42')).toBe(42);
    expect(parseStartTime('1.5')).toBe(1.5);
    expect(parseStartTime(['7', '9'])).toBe(7);
  });

  it('rejects anything else', () => {
    for (const value of [undefined, null, '', '-1', 'abc', '1e3', ' 3']) expect(parseStartTime(value)).toBeNull();
  });
});
