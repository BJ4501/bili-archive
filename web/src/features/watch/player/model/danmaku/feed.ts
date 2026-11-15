import type { DanmakuItem } from '@/api/types';

export const WINDOW_SECONDS = 360;
export const RETRY_MS = 5000;

export type WindowFetcher = (from: number, to: number, signal: AbortSignal) => Promise<DanmakuItem[]>;

export const windowIndex = (seconds: number, size = WINDOW_SECONDS): number => Math.max(0, Math.floor(seconds / size));

export function windowsToLoad(seconds: number, duration: number, size = WINDOW_SECONDS): number[] {
  const current = windowIndex(seconds, size);
  const last = duration > 0 ? Math.ceil(duration / size) - 1 : current + 1;
  return [current, current + 1].filter((i) => i <= Math.max(last, current));
}

function lowerBound(items: DanmakuItem[], ms: number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.progress_ms < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function itemsBetween(items: DanmakuItem[], fromMs: number, toMs: number): DanmakuItem[] {
  return items.slice(lowerBound(items, fromMs), lowerBound(items, toMs));
}

export class DanmakuFeed {
  private readonly loaded = new Map<number, DanmakuItem[]>();
  private readonly pending = new Map<number, AbortController>();
  private readonly failedAt = new Map<number, number>();

  constructor(
    private readonly fetcher: WindowFetcher,
    private readonly duration: number,
    private readonly size = WINDOW_SECONDS,
    private readonly now: () => number = Date.now,
  ) {}

  ensure(seconds: number): void {
    for (const index of windowsToLoad(seconds, this.duration, this.size)) {
      if (this.loaded.has(index) || this.pending.has(index)) continue;
      const failed = this.failedAt.get(index);
      if (failed !== undefined && this.now() - failed < RETRY_MS) continue;
      void this.load(index);
    }
  }

  ready(fromSeconds: number, toSeconds: number): boolean {
    for (let i = windowIndex(fromSeconds, this.size); i <= windowIndex(toSeconds, this.size); i++) {
      if (!this.loaded.has(i)) return false;
    }
    return true;
  }

  between(fromSeconds: number, toSeconds: number): DanmakuItem[] {
    const result: DanmakuItem[] = [];
    for (let i = windowIndex(fromSeconds, this.size); i <= windowIndex(toSeconds, this.size); i++) {
      result.push(...itemsBetween(this.loaded.get(i) ?? [], fromSeconds * 1000, toSeconds * 1000));
    }
    return result;
  }

  reset(seconds: number): void {
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
    this.failedAt.clear();
    const current = windowIndex(seconds, this.size);
    for (const index of [...this.loaded.keys()]) {
      if (Math.abs(index - current) > 1) this.loaded.delete(index);
    }
  }

  dispose(): void {
    this.reset(0);
    this.loaded.clear();
  }

  get loadedWindows(): number[] {
    return [...this.loaded.keys()].sort((a, b) => a - b);
  }

  private async load(index: number): Promise<void> {
    const controller = new AbortController();
    this.pending.set(index, controller);
    try {
      const items = await this.fetcher(index * this.size, (index + 1) * this.size, controller.signal);
      if (controller.signal.aborted) return;
      this.loaded.set(
        index,
        [...items].sort((a, b) => a.progress_ms - b.progress_ms),
      );
      this.failedAt.delete(index);
    } catch {
      if (!controller.signal.aborted) this.failedAt.set(index, this.now());
    } finally {
      if (this.pending.get(index) === controller) this.pending.delete(index);
    }
  }
}
