import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { correspondPath, parseRefreshCsrf } from '../../src/integrations/bilibili/auth.js';
import { CircuitBreaker } from '../../src/integrations/bilibili/circuit.js';
import {
  cookiesFromUrl,
  generateUuid,
  parseCookieText,
  ticketSign,
} from '../../src/integrations/bilibili/credentials.js';
import { CircuitOpenError } from '../../src/integrations/bilibili/errors.js';
import { av2bv, bv2av, mixinKey, signWbi } from '../../src/integrations/bilibili/identity.js';
import { RateLimiter, TokenBucket } from '../../src/integrations/bilibili/rate-limit.js';

const img = '7cd084941338484aae1ad9425b84077c',
  sub = '4932caff0ff746eab6f01bf08b70ac45';
describe('existing Bilibili wire protocols', () => {
  it('matches the original WBI vectors and percent encoding', () => {
    const mixin = mixinKey(img, sub);
    expect(mixin).toBe('ea1db124af3c7062474693fa704f4ff8');
    expect(signWbi({ foo: '114', bar: '514', zab: 1919810 }, mixin, 1702204169)).toEqual({
      bar: '514',
      foo: '114',
      wts: '1702204169',
      zab: '1919810',
      w_rid: '8f6f2b5b3d485fe1886cec6a0be8c5d4',
    });
    expect(signWbi({ q: "a!b'c(d)e*", w_rid: 'stale', wts: 1 }, mixin, 100)).toEqual(
      signWbi({ q: 'abcde' }, mixin, 100),
    );
    expect(signWbi({ keyword: 'a b/中' }, mixin, 1).w_rid).toBe(
      createHash('md5').update(`keyword=a%20b%2F%E4%B8%AD&wts=1${mixin}`).digest('hex'),
    );
  });
  it.each([1n, 170001n, 117465275176769n, (1n << 51n) - 1n])('converts AID %s without 32-bit truncation', (aid) => {
    expect(bv2av(av2bv(aid))).toBe(aid);
  });
  it('preserves known BV identities', () => {
    expect(av2bv(170001n)).toBe('BV17x411w7KC');
    expect(av2bv(117465275176769n)).toBe('BV1ASnE65EWM');
    expect(() => av2bv(0)).toThrow();
    expect(() => bv2av('not-a-bvid')).toThrow();
  });
  it('preserves ticket and device UUID formats', () => {
    expect(ticketSign(1700000000)).toBe('bb79f0d980ffbb51597aa1a3e8b55603025cc1322ac766f4c1a98852e6182514');
    expect(generateUuid(1700000012345)).toMatch(/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}12345infoc$/);
    expect(correspondPath(1700000012345)).toMatch(/^[0-9a-f]{256}$/);
    expect(parseRefreshCsrf('<div id="1-name"> csrf-value </div>')).toBe('csrf-value');
    expect(() => parseRefreshCsrf('<div>none</div>')).toThrow();
  });
  it('imports only authentication cookies, retaining escaped bytes', () => {
    expect(parseCookieText('Cookie: SESSDATA=abc%2C1==; bili_jct=csrf; other=ignored')).toEqual({
      SESSDATA: 'abc%2C1==',
      bili_jct: 'csrf',
    });
    expect(
      parseCookieText(
        '#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsession\n.bilibili.com\tTRUE\t/\tTRUE\t0\tbili_jct\tcsrf',
      ),
    ).toEqual({ SESSDATA: 'session', bili_jct: 'csrf' });
    expect(cookiesFromUrl('https://example.invalid/?SESSDATA=a%2Bb&bili_jct=csrf&other=x')).toEqual({
      SESSDATA: 'a%2Bb',
      bili_jct: 'csrf',
    });
    expect(() => parseCookieText('SESSDATA=only')).toThrow('bili_jct');
  });
});

describe('rate and risk policies', () => {
  it('refills the one-request bucket', () => {
    const bucket = new TokenBucket(0.5, 1, 0);
    expect(bucket.waitTime(0)).toBe(0);
    bucket.take(0);
    expect(bucket.waitTime(0)).toBe(2);
    expect(bucket.waitTime(1)).toBe(1);
    expect(bucket.waitTime(2)).toBe(0);
  });
  it('serves higher priority first and removes cancelled waiters', async () => {
    const limiter = new RateLimiter(100);
    await limiter.acquire();
    const order: number[] = [];
    await Promise.all(
      [4, 3, 1, 0, 2].map(async (priority) => {
        await limiter.acquire(priority);
        order.push(priority);
      }),
    );
    expect(order).toEqual([0, 1, 2, 3, 4]);
    const controller = new AbortController();
    const waiting = limiter.acquire(0, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toBeDefined();
    expect(limiter.waiting).toBe(0);
  });
  it('lets other priorities proceed while a quota is depleted', async () => {
    let now = 0;
    const limiter = new RateLimiter(10, { quotas: { 4: 0.1 }, now: () => now });
    await limiter.acquire(4);
    const order: number[] = [];
    const backfill = limiter.acquire(4).then(() => {
      order.push(4);
    });
    now = 0.2;
    limiter.setRate(10);
    await limiter.acquire(0);
    order.push(0);
    expect(order).toEqual([0]);
    now = 1;
    limiter.setRate(10);
    await backfill;
    expect(order).toEqual([0, 4]);
  });
  it('restores pauses, probes serially and keeps exponential backoff memory', () => {
    let now = 1000000;
    const breaker = new CircuitBreaker({ now: () => now, random: () => 0 });
    expect(breaker.trip('captcha')).toBe(true);
    expect(breaker.trip('late')).toBe(false);
    expect(breaker.pausedFor()).toBe(1800);
    const restored = new CircuitBreaker({ now: () => now });
    restored.restore(breaker.snapshot());
    expect(() => restored.check()).toThrow(CircuitOpenError);
    now += 1800;
    expect(breaker.check()).toBe(true);
    expect(() => breaker.check()).toThrow('probing');
    expect(breaker.recordSuccess(true)).toBe(false);
    expect(breaker.check()).toBe(true);
    expect(breaker.recordSuccess(true)).toBe(true);
    now += 60;
    breaker.trip('again');
    expect(breaker.status().retry_in).toBe(3600);
  });
});
