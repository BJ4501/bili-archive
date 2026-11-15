import { describe, expect, it } from 'vitest';
import {
  FIXED_SECONDS,
  GAP_PX,
  SCROLL_SECONDS,
  TrackAllocator,
  scrollFits,
  scrollSpeed,
  scrollX,
  trackCount,
} from './layout';

const W = 1000;
const scroll = (start: number, width: number) => ({ start, width, speed: scrollSpeed(width, W) });

describe('scroll geometry', () => {
  it('enters from the right edge and leaves after SCROLL_SECONDS', () => {
    const item = scroll(2, 200);
    expect(scrollX(item, W, 2)).toBe(W);
    expect(scrollX(item, W, 2 + SCROLL_SECONDS)).toBe(-200);
  });

  it('waits for the previous item to fully enter plus a gap', () => {
    const prev = scroll(0, 200);
    const enterTime = (200 + GAP_PX) / prev.speed;
    expect(scrollFits(prev, scroll(enterTime * 0.9, 200), W)).toBe(false);
    expect(scrollFits(prev, scroll(enterTime, 200), W)).toBe(true);
  });

  it('rejects a faster follower that would catch up before the previous item leaves', () => {
    const prev = scroll(0, 20);
    const enterTime = (20 + GAP_PX) / prev.speed;
    expect(scrollFits(prev, scroll(enterTime, 900), W)).toBe(false);
    expect(scrollFits(prev, scroll(SCROLL_SECONDS - W / scrollSpeed(900, W), 900), W)).toBe(true);
    expect(scrollFits(prev, scroll(-1, 20), W)).toBe(false);
  });
});

describe('TrackAllocator', () => {
  it('counts tracks from area and line height', () => {
    expect(trackCount(270, 30)).toBe(9);
    expect(trackCount(10, 30)).toBe(1);
  });

  it('assigns the first free scroll track and drops when all collide', () => {
    const tracks = new TrackAllocator(2, W);
    expect(tracks.place('scroll', scroll(0, 300))).toBe(0);
    expect(tracks.place('scroll', scroll(0.1, 300))).toBe(1);
    expect(tracks.place('scroll', scroll(0.2, 300))).toBe(-1);
    expect(tracks.place('scroll', scroll(4, 300))).toBe(0);
  });

  it('keeps top and bottom items for FIXED_SECONDS and separates kinds', () => {
    const tracks = new TrackAllocator(2, W);
    const fixed = (start: number) => ({ start, width: 100, speed: 0 });
    expect(tracks.place('top', fixed(0))).toBe(0);
    expect(tracks.place('bottom', fixed(0))).toBe(0);
    expect(tracks.place('top', fixed(1))).toBe(1);
    expect(tracks.place('top', fixed(2))).toBe(-1);
    expect(tracks.place('top', fixed(FIXED_SECONDS))).toBe(0);
    tracks.clear();
    expect(tracks.place('top', fixed(0))).toBe(0);
  });
});
