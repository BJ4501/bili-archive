// F-WEB-3: DOM danmaku overlay driven by the <video> clock on requestAnimationFrame.
// Comments are fetched in time windows through DanmakuFeed; each frame spawns items between
// the last cursor and currentTime into TrackAllocator lanes and moves scrolling spans.
// A backward seek or a jump of more than JUMP_SECONDS clears the screen and resyncs.
// Settings changes are applied live: filters prune visible items, layout changes clear them.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { getDanmaku } from '@/api/player';
import type { DanmakuItem } from '@/api/types';
import { DanmakuFeed } from './model/danmaku/feed';
import { colorHex, danmakuKind, isBlocked, keepByDensity, parseRules } from './model/danmaku/filter';
import {
  FIXED_SECONDS,
  SCROLL_SECONDS,
  TrackAllocator,
  scrollSpeed,
  scrollX,
  trackCount,
  type DanmakuKind,
  type Placed,
} from './model/danmaku/layout';
import type { DanmakuSettings } from './model/danmaku/settings';

interface Props {
  cid: string;
  duration: number;
  video: HTMLVideoElement | null;
  settings: DanmakuSettings;
}
interface Active {
  el: HTMLSpanElement;
  kind: DanmakuKind;
  placed: Placed;
}
const BASE_FONT = 25;
const LINE_RATIO = 1.25;
const JUMP_SECONDS = 2;
const FONT_FAMILY = 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
const lifetime = (kind: DanmakuKind): number => (kind === 'scroll' ? SCROLL_SECONDS : FIXED_SECONDS);
const font = (px: number): string => `600 ${px}px ${FONT_FAMILY}`;

export default function DanmakuLayer({ cid, duration, video, settings }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const latest = useRef(settings);
  const update = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    latest.current = settings;
  }, [settings]);
  useEffect(() => {
    const el = area.current;
    if (!el || !video) return;
    const measure = document.createElement('canvas').getContext('2d');
    const feed = new DanmakuFeed(
      (from, to, signal) => getDanmaku(cid, from, to, signal).then((window) => window.items),
      duration,
    );
    let allocator: TrackAllocator | null = null;
    let active: Active[] = [];
    let previous = latest.current;
    let rules = parseRules(previous.blocked);
    let cursor = 0;
    let lastTime = 0;
    let frame = 0;
    const lineHeight = () => BASE_FONT * latest.current.fontScale * LINE_RATIO;

    function textWidth(text: string, px: number): number {
      if (!measure) return text.length * px;
      measure.font = font(px);
      return measure.measureText(text).width;
    }
    function clearScreen(): void {
      for (const item of active) item.el.remove();
      active = [];
      allocator = null;
    }
    function currentAllocator(element: HTMLDivElement): TrackAllocator {
      const count = trackCount(element.clientHeight, lineHeight());
      if (!allocator || allocator.screenWidth !== element.clientWidth || allocator.count !== count) {
        clearScreen();
        allocator = new TrackAllocator(count, element.clientWidth);
      }
      return allocator;
    }
    function shown(kind: DanmakuKind): boolean {
      const { showScroll, showTop, showBottom } = latest.current;
      return { scroll: showScroll, top: showTop, bottom: showBottom }[kind];
    }
    function visible(item: DanmakuItem, kind: DanmakuKind): boolean {
      return shown(kind) && keepByDensity(item.dmid, latest.current.density) && !isBlocked(item.content, rules);
    }
    function prune(): void {
      active = active.filter((item) => {
        const keep = shown(item.kind) && !isBlocked(item.el.textContent ?? '', rules);
        if (!keep) item.el.remove();
        return keep;
      });
    }
    function spawn(element: HTMLDivElement, item: DanmakuItem, now: number): void {
      const kind = danmakuKind(item.mode);
      const start = item.progress_ms / 1000;
      if (!kind || now - start >= lifetime(kind) || !visible(item, kind)) return;
      const tracks = currentAllocator(element);
      const px = Math.round(Math.min(64, Math.max(12, (item.fontsize || BASE_FONT) * latest.current.fontScale)));
      const width = textWidth(item.content, px);
      const placed = { start, width, speed: kind === 'scroll' ? scrollSpeed(width, tracks.screenWidth) : 0 };
      const track = tracks.place(kind, placed);
      if (track < 0) return;
      const span = document.createElement('span');
      span.className = `dm dm-${kind}`;
      span.textContent = item.content;
      span.style.color = colorHex(item.color);
      span.style.font = font(px);
      span.style[kind === 'bottom' ? 'bottom' : 'top'] = `${track * lineHeight()}px`;
      element.append(span);
      active.push({ el: span, kind, placed });
    }
    function render(now: number, width: number): void {
      active = active.filter((item) => {
        const age = now - item.placed.start;
        if (age < 0 || age >= lifetime(item.kind)) {
          item.el.remove();
          return false;
        }
        if (item.kind === 'scroll') item.el.style.transform = `translateX(${scrollX(item.placed, width, now)}px)`;
        return true;
      });
    }
    function resync(time: number): void {
      clearScreen();
      cursor = time;
      lastTime = time;
      feed.reset(time);
    }
    const tick = (): void => {
      frame = requestAnimationFrame(tick);
      const now = video.currentTime;
      if (now < lastTime || now - lastTime > JUMP_SECONDS) resync(now);
      lastTime = now;
      feed.ensure(now);
      if (now > cursor && feed.ready(cursor, now)) {
        for (const item of feed.between(cursor, now)) spawn(el, item, now);
        cursor = now;
      }
      render(now, el.clientWidth);
    };
    function stop(): void {
      cancelAnimationFrame(frame);
      frame = 0;
      clearScreen();
    }
    function start(): void {
      stop();
      if (!latest.current.enabled) return;
      resync(video!.currentTime);
      frame = requestAnimationFrame(tick);
    }
    update.current = () => {
      const next = latest.current;
      if (next.enabled !== previous.enabled) start();
      if (next.blocked !== previous.blocked) {
        rules = parseRules(next.blocked);
        prune();
      }
      if (
        next.showScroll !== previous.showScroll ||
        next.showTop !== previous.showTop ||
        next.showBottom !== previous.showBottom
      )
        prune();
      if (
        frame &&
        (next.area !== previous.area || next.fontScale !== previous.fontScale || next.density !== previous.density)
      )
        clearScreen();
      previous = next;
    };
    const onSeeking = () => resync(video.currentTime);
    video.addEventListener('seeking', onSeeking);
    start();
    return () => {
      update.current = null;
      stop();
      feed.dispose();
      video.removeEventListener('seeking', onSeeking);
    };
  }, [cid, duration, video]);
  useEffect(() => {
    update.current?.();
  }, [settings]);
  return (
    <div
      className="danmaku-layer pointer-events-none absolute inset-x-0 top-0 bottom-[2.75rem] overflow-hidden"
      style={{ opacity: settings.opacity }}
      aria-hidden="true"
    >
      <div ref={area} className="danmaku-area relative overflow-hidden" style={{ height: `${settings.area * 100}%` }} />
    </div>
  );
}
