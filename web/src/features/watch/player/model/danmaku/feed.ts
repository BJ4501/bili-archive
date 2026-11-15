import type { DanmakuItem } from '@/api/types';

// 按六分钟窗口缓存并预取下一窗，避免逐帧请求弹幕接口。
export const WINDOW_SECONDS = 360;
// 失败窗口按间隔重试，不能让动画循环每帧重复发出失败请求。
export const RETRY_MS = 5000;

/** 窗口边界以秒计，返回项的 progress_ms 以毫秒计；调用方传入取消信号。 */
export type WindowFetcher = (from: number, to: number, signal: AbortSignal) => Promise<DanmakuItem[]>;

export const windowIndex = (seconds: number, size = WINDOW_SECONDS): number => Math.max(0, Math.floor(seconds / size));

/** 加载当前窗并预取下一窗；已知总时长时不预取超出末尾的下一窗。 */
export function windowsToLoad(seconds: number, duration: number, size = WINDOW_SECONDS): number[] {
  const current = windowIndex(seconds, size);
  const last = duration > 0 ? Math.ceil(duration / size) - 1 : current + 1;
  return [current, current + 1].filter((i) => i <= Math.max(last, current));
}

function lowerBound(items: DanmakuItem[], ms: number): number {
  let lo = 0;
  let hi = items.length;

  // 二分查找首个时间不小于 ms 的位置，保留同一时刻的所有弹幕。
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.progress_ms < ms) lo = mid + 1;
    else hi = mid;
  }

  return lo;
}

/** 输入须按 progress_ms 升序排列；区间左闭右开，避免相邻帧重复生成弹幕。 */
export function itemsBetween(items: DanmakuItem[], fromMs: number, toMs: number): DanmakuItem[] {
  return items.slice(lowerBound(items, fromMs), lowerBound(items, toMs));
}

/** 管理窗口缓存、请求去重与取消；加载失败按间隔重试，不向动画循环抛出。 */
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

  /** 触发尚未缓存且不在冷却期的请求，不等待网络完成。 */
  ensure(seconds: number): void {
    for (const index of windowsToLoad(seconds, this.duration, this.size)) {
      if (this.loaded.has(index) || this.pending.has(index)) continue;

      const failed = this.failedAt.get(index);
      if (failed !== undefined && this.now() - failed < RETRY_MS) continue;

      void this.load(index);
    }
  }

  /** 渲染游标前进前确认沿途窗口已就绪，避免跳过迟到的数据。 */
  ready(fromSeconds: number, toSeconds: number): boolean {
    for (let i = windowIndex(fromSeconds, this.size); i <= windowIndex(toSeconds, this.size); i++) {
      if (!this.loaded.has(i)) return false;
    }

    return true;
  }

  /** 合并播放时间区间内的缓存项；调用方先用 ready 区分未加载与空窗口。 */
  between(fromSeconds: number, toSeconds: number): DanmakuItem[] {
    const result: DanmakuItem[] = [];
    for (let i = windowIndex(fromSeconds, this.size); i <= windowIndex(toSeconds, this.size); i++) {
      result.push(...itemsBetween(this.loaded.get(i) ?? [], fromSeconds * 1000, toSeconds * 1000));
    }

    return result;
  }

  /** 跳转时取消旧请求、清除重试冷却，只保留目标附近的相邻窗口缓存。 */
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
      // 跳转后可能已对同一窗口重发请求，旧请求不能删除新的控制器。
      if (this.pending.get(index) === controller) this.pending.delete(index);
    }
  }
}
