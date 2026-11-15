export type DanmakuKind = 'scroll' | 'top' | 'bottom';

export const SCROLL_SECONDS = 8;
export const FIXED_SECONDS = 4;
// 后一条入场前留出文字间距，防止首尾紧贴；高速追撞仍需另行判断。
export const GAP_PX = 24;

/** 已分配弹幕的几何信息；时间以秒计，宽度和速度分别以像素、像素/秒计。 */
export interface Placed {
  start: number;
  width: number;
  speed: number;
}

/** 保持从右侧入场到完全离屏的时长一致，因此长文本移动更快。 */
export const scrollSpeed = (width: number, screenWidth: number, seconds = SCROLL_SECONDS): number =>
  (screenWidth + width) / seconds;

export const scrollX = (item: Placed, screenWidth: number, time: number): number =>
  screenWidth - item.speed * (time - item.start);

/** 同轨滚动需同时满足入场间距和离屏前不追撞的条件。 */
export function scrollFits(prev: Placed, next: Placed, screenWidth: number, seconds = SCROLL_SECONDS): boolean {
  const elapsed = next.start - prev.start;
  if (elapsed < 0 || elapsed * prev.speed < prev.width + GAP_PX) return false;
  if (next.speed <= prev.speed) return true;

  // 后弹幕更快时，其头部抵达左边界不能早于前弹幕尾部离屏。
  return next.start + screenWidth / next.speed >= prev.start + seconds;
}

/** 固定弹幕不可移动避让，必须等上一条完整展示结束才能复用轨道。 */
export const fixedFits = (prev: Placed, next: Placed, seconds = FIXED_SECONDS): boolean =>
  next.start >= prev.start && next.start - prev.start >= seconds;

export const trackCount = (areaHeight: number, lineHeight: number): number =>
  Math.max(1, Math.floor(areaHeight / lineHeight));

/** 各种弹幕独立分配轨道；无可用轨道时返回 -1，调用方丢弃本条而不挤占。 */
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
