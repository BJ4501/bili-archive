import { describe, expect, it } from 'vitest';
import { loginLocation, safeNext } from './navigation';

describe('safeNext', () => {
  it.each([
    ['/watch/BV17x411w7KC', '/watch/BV17x411w7KC'],
    ['/admin/jobs?status=failed#top', '/admin/jobs?status=failed#top'],
    [['/admin', '/x'], '/admin'],
  ])('keeps local path %j', (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    '',
    'watch/BV1',
    'https://evil.example/',
    '//evil.example/x',
    '/\\evil.example',
    '/login',
    '/login?next=/admin',
    '/a\nb',
    42,
  ])('falls back to / for %j', (input) => {
    expect(safeNext(input)).toBe('/');
  });
});

describe('loginLocation', () => {
  it('carries the original path', () => {
    expect(loginLocation('/watch/BV1?p=2')).toBe('/login?next=%2Fwatch%2FBV1%3Fp%3D2');
  });

  it('omits next for the root and login pages', () => {
    expect(loginLocation('/')).toBe('/login');
    expect(loginLocation('/login?next=/x')).toBe('/login');
  });
});
