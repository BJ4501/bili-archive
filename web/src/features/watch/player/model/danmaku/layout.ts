export type DanmakuKind = 'scroll' | 'top' | 'bottom';

export const SCROLL_SECONDS = 8;
export const FIXED_SECONDS = 4;
export const GAP_PX = 24;

export interface Placed {
  start: number;
  width: number;
  speed: number;
}

export const scrollSpeed = (width: number, screenWidth: number, seconds = SCROLL_SECONDS): number =>
  (screenWidth + width) / seconds;

export const scrollX = (item: Placed, screenWidth: number, time: number): number =>
  screenWidth - item.speed * (time - item.start);

export function scrollFits(prev: Placed, next: Placed, screenWidth: number, seconds = SCROLL_SECONDS): boolean {
  const elapsed = next.start - prev.start;
  if (elapsed < 0 || elapsed * prev.speed < prev.width + GAP_PX) return false;
  if (next.speed <= prev.speed) return true;
  return next.start + screenWidth / next.speed >= prev.start + seconds;
}

export const fixedFits = (prev: Placed, next: Placed, seconds = FIXED_SECONDS): boolean =>
  next.start >= prev.start && next.start - prev.start >= seconds;

export const trackCount = (areaHeight: number, lineHeight: number): number =>
  Math.max(1, Math.floor(areaHeight / lineHeight));

export class TrackAllocator {
  private tracks: Record<DanmakuKind, (Placed | null)[]>;

  constructor(
    readonly count: number,
    readonly screenWidth: number,
  ) {
    this.tracks = { scroll: [], top: [], bottom: [] };
    this.clear();
  }

  clear(): void {
    this.tracks = {
      scroll: Array<Placed | null>(this.count).fill(null),
      top: Array<Placed | null>(this.count).fill(null),
      bottom: Array<Placed | null>(this.count).fill(null),
    };
  }

  place(kind: DanmakuKind, item: Placed): number {
    const lanes = this.tracks[kind];
    const index = lanes.findIndex(
      (prev) => prev === null || (kind === 'scroll' ? scrollFits(prev, item, this.screenWidth) : fixedFits(prev, item)),
    );
    if (index >= 0) lanes[index] = item;
    return index;
  }
}
