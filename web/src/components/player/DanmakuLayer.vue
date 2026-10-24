<script setup lang="ts">
// F-WEB-3: DOM danmaku overlay driven by the <video> clock on requestAnimationFrame.
// Comments are fetched in time windows through DanmakuFeed; each frame spawns items between
// the last cursor and currentTime into TrackAllocator lanes and moves scrolling spans.
// A backward seek or a jump of more than JUMP_SECONDS clears the screen and resyncs.
// Settings changes are applied live: filters prune visible items, layout changes clear them.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { getDanmaku } from '../../api/player'
import type { DanmakuItem } from '../../api/types'
import { DanmakuFeed } from '../../lib/danmaku/feed'
import { colorHex, danmakuKind, isBlocked, keepByDensity, parseRules } from '../../lib/danmaku/filter'
import {
  FIXED_SECONDS,
  SCROLL_SECONDS,
  TrackAllocator,
  scrollSpeed,
  scrollX,
  trackCount,
  type DanmakuKind,
  type Placed,
} from '../../lib/danmaku/layout'
import type { DanmakuSettings } from '../../lib/danmaku/settings'

const props = defineProps<{
  cid: string
  duration: number
  video: HTMLVideoElement | null
  settings: DanmakuSettings
}>()

interface Active {
  el: HTMLSpanElement
  kind: DanmakuKind
  placed: Placed
}

const BASE_FONT = 25
const LINE_RATIO = 1.25
const JUMP_SECONDS = 2
const FONT_FAMILY = 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif'

const area = ref<HTMLDivElement | null>(null)
const measure = document.createElement('canvas').getContext('2d')
let feed: DanmakuFeed | null = null
let allocator: TrackAllocator | null = null
let active: Active[] = []
let rules = parseRules(props.settings.blocked)
let cursor = 0
let lastTime = 0
let frame = 0

const lifetime = (kind: DanmakuKind): number => (kind === 'scroll' ? SCROLL_SECONDS : FIXED_SECONDS)
const lineHeight = (): number => BASE_FONT * props.settings.fontScale * LINE_RATIO
const font = (px: number): string => `600 ${px}px ${FONT_FAMILY}`

function textWidth(text: string, px: number): number {
  if (!measure) return text.length * px
  measure.font = font(px)
  return measure.measureText(text).width
}

function clearScreen(): void {
  for (const item of active) item.el.remove()
  active = []
  allocator = null
}

function currentAllocator(el: HTMLDivElement): TrackAllocator {
  const count = trackCount(el.clientHeight, lineHeight())
  if (!allocator || allocator.screenWidth !== el.clientWidth || allocator.count !== count) {
    clearScreen()
    allocator = new TrackAllocator(count, el.clientWidth)
  }
  return allocator
}

function shown(kind: DanmakuKind): boolean {
  const { showScroll, showTop, showBottom } = props.settings
  return { scroll: showScroll, top: showTop, bottom: showBottom }[kind]
}

function visible(item: DanmakuItem, kind: DanmakuKind): boolean {
  return shown(kind) && keepByDensity(item.dmid, props.settings.density) && !isBlocked(item.content, rules)
}

function prune(): void {
  active = active.filter((item) => {
    const keep = shown(item.kind) && !isBlocked(item.el.textContent ?? '', rules)
    if (!keep) item.el.remove()
    return keep
  })
}

function spawn(el: HTMLDivElement, item: DanmakuItem, now: number): void {
  const kind = danmakuKind(item.mode)
  const start = item.progress_ms / 1000
  if (!kind || now - start >= lifetime(kind) || !visible(item, kind)) return
  const tracks = currentAllocator(el)
  const px = Math.round(Math.min(64, Math.max(12, (item.fontsize || BASE_FONT) * props.settings.fontScale)))
  const width = textWidth(item.content, px)
  const placed = { start, width, speed: kind === 'scroll' ? scrollSpeed(width, tracks.screenWidth) : 0 }
  const track = tracks.place(kind, placed)
  if (track < 0) return
  const span = document.createElement('span')
  span.className = `dm dm-${kind}`
  span.textContent = item.content
  span.style.color = colorHex(item.color)
  span.style.font = font(px)
  span.style[kind === 'bottom' ? 'bottom' : 'top'] = `${track * lineHeight()}px`
  el.append(span)
  active.push({ el: span, kind, placed })
}

function render(now: number, width: number): void {
  active = active.filter((item) => {
    const age = now - item.placed.start
    if (age < 0 || age >= lifetime(item.kind)) {
      item.el.remove()
      return false
    }
    if (item.kind === 'scroll') item.el.style.transform = `translateX(${scrollX(item.placed, width, now)}px)`
    return true
  })
}

function resync(time: number): void {
  clearScreen()
  cursor = time
  lastTime = time
  feed?.reset(time)
}

function tick(): void {
  frame = requestAnimationFrame(tick)
  const el = area.value
  const video = props.video
  if (!el || !video || !feed) return
  const now = video.currentTime
  if (now < lastTime || now - lastTime > JUMP_SECONDS) resync(now)
  lastTime = now
  feed.ensure(now)
  if (now > cursor && feed.ready(cursor, now)) {
    for (const item of feed.between(cursor, now)) spawn(el, item, now)
    cursor = now
  }
  render(now, el.clientWidth)
}

function start(): void {
  stop()
  if (!props.settings.enabled) return
  resync(props.video?.currentTime ?? 0)
  frame = requestAnimationFrame(tick)
}

function stop(): void {
  cancelAnimationFrame(frame)
  frame = 0
  clearScreen()
}

function onSeeking(): void {
  if (props.video) resync(props.video.currentTime)
}

watch(
  () => [props.cid, props.duration] as const,
  ([cid, duration]) => {
    feed?.dispose()
    feed = new DanmakuFeed(
      (from, to, signal) => getDanmaku(cid, from, to, signal).then((w) => w.items),
      duration,
    )
    if (frame) start()
  },
  { immediate: true },
)

watch(
  () => props.video,
  (video, old) => {
    old?.removeEventListener('seeking', onSeeking)
    video?.addEventListener('seeking', onSeeking)
  },
  { immediate: true },
)

watch(() => props.settings.enabled, start)
watch(
  () => props.settings.blocked,
  (blocked) => {
    rules = parseRules(blocked)
    prune()
  },
  { deep: true },
)
watch(() => [props.settings.showScroll, props.settings.showTop, props.settings.showBottom], prune)
watch(
  () => [props.settings.area, props.settings.fontScale, props.settings.density],
  () => {
    if (frame) clearScreen()
  },
)

onMounted(start)
onBeforeUnmount(() => {
  stop()
  feed?.dispose()
  props.video?.removeEventListener('seeking', onSeeking)
})
</script>

<template>
  <div class="danmaku-layer" :style="{ opacity: settings.opacity }" aria-hidden="true">
    <div ref="area" class="danmaku-area" :style="{ height: `${settings.area * 100}%` }" />
  </div>
</template>
