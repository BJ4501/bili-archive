import { describe, expect, it, vi } from 'vitest';
import type { DanmakuItem } from '@/api/types';
import { DanmakuFeed, RETRY_MS, itemsBetween, windowIndex, windowsToLoad, type WindowFetcher } from './feed';

const dm = (progress_ms: number, dmid = String(progress_ms)): DanmakuItem => ({
  dmid,
  progress_ms,
  mode: 1,
  fontsize: 25,
  color: 0xffffff,
  ctime: null,
  mid_hash: null,
  content: dmid,
  pool: 0,
  weight: 0,
  attr: 0,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('window scheduling', () => {
  it('maps seconds to 6-minute windows and prefetches the next one', () => {
    expect(windowIndex(0)).toBe(0);
    expect(windowIndex(359.9)).toBe(0);
    expect(windowIndex(360)).toBe(1);
    expect(windowIndex(-3)).toBe(0);
    expect(windowsToLoad(10, 760)).toEqual([0, 1]);
    expect(windowsToLoad(400, 760)).toEqual([1, 2]);
    expect(windowsToLoad(750, 760)).toEqual([2]);
    expect(windowsToLoad(3, 4)).toEqual([0]);
    expect(windowsToLoad(3, 0)).toEqual([0, 1]);
  });

  it('selects items with from <= progress < to', () => {
    const items = [dm(0), dm(500), dm(500, 'b'), dm(900), dm(1500)];
    expect(itemsBetween(items, 500, 1500).map((d) => d.dmid)).toEqual(['500', 'b', '900']);
    expect(itemsBetween(items, 0, 1)).toHaveLength(1);
    expect(itemsBetween(items, 2000, 3000)).toEqual([]);
  });
});

describe('DanmakuFeed', () => {
  it('loads the current and next window once and serves items across windows', async () => {
    const fetcher = vi.fn<WindowFetcher>(async (from) => [dm(from * 1000 + 1000), dm(from * 1000 + 5)]);
    const feed = new DanmakuFeed(fetcher, 760);
    feed.ensure(10);
    feed.ensure(11);
    expect(feed.ready(10, 11)).toBe(false);
    await flush();
    expect(fetcher.mock.calls.map(([from, to]) => [from, to])).toEqual([
      [0, 360],
      [360, 720],
    ]);
    expect(feed.ready(10, 370)).toBe(true);
    expect(feed.between(0, 361.5).map((d) => d.progress_ms)).toEqual([5, 1000, 360_005, 361_000]);
  });

  it('aborts in-flight loads on seek and drops distant windows', async () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<WindowFetcher>(async (from, _to, signal) => {
      signals.push(signal);
      if (from >= 720) await new Promise(() => {});
      return [dm(from * 1000)];
    });
    const feed = new DanmakuFeed(fetcher, 2000);
    feed.ensure(0);
    await flush();
    feed.ensure(721);
    await flush();
    expect(feed.loadedWindows).toEqual([0, 1]);
    feed.reset(1500);
    expect(signals.slice(2).every((s) => s.aborted)).toBe(true);
    expect(feed.loadedWindows).toEqual([]);
    fetcher.mockClear();
    feed.ensure(1500);
    expect(fetcher.mock.calls.map(([from, to]) => [from, to])).toEqual([
      [1440, 1800],
      [1800, 2160],
    ]);
  });

  it('backs off after a failed window before retrying', async () => {
    let clock = 0;
    const fetcher = vi
      .fn<WindowFetcher>()
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValue([dm(1)]);
    const feed = new DanmakuFeed(fetcher, 100, 360, () => clock);
    feed.ensure(0);
    await flush();
    feed.ensure(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock = RETRY_MS;
    feed.ensure(0);
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(feed.between(0, 1).length).toBe(1);
  });
});
