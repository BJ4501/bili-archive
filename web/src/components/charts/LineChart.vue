<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  type Series,
  extent,
  formatTick,
  linePath,
  nearest,
  niceTicks,
  scale,
  segments,
  timeTicks,
  timeline,
  valueAt,
} from '../../lib/charts/lineChart'
import { formatDateTime } from '../../lib/format'

const props = withDefaults(
  defineProps<{
    title: string
    series: Series[]
    height?: number
    format?: (value: number) => string
    empty?: string
  }>(),
  { height: 160, format: (value: number) => String(value), empty: '暂无数据' },
)

const MARGIN = { top: 8, right: 12, bottom: 22, left: 56 }
const root = ref<HTMLElement | null>(null)
const width = ref(600)
const hover = ref<number | null>(null)
let observer: ResizeObserver | null = null

onMounted(() => {
  if (!root.value || typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(([entry]) => {
    if (entry) width.value = Math.max(240, Math.round(entry.contentRect.width))
  })
  observer.observe(root.value)
})
onBeforeUnmount(() => observer?.disconnect())

const bounds = computed(() => extent(props.series))
const yTicks = computed(() => (bounds.value ? niceTicks(bounds.value.v0, bounds.value.v1) : []))
const plot = computed(() => ({
  left: MARGIN.left,
  right: width.value - MARGIN.right,
  top: MARGIN.top,
  bottom: props.height - MARGIN.bottom,
}))
const x = computed(() => scale([bounds.value?.t0 ?? 0, bounds.value?.t1 ?? 1], [plot.value.left, plot.value.right]))
const y = computed(() => {
  const ticks = yTicks.value
  return scale([ticks[0] ?? 0, ticks[ticks.length - 1] ?? 1], [plot.value.bottom, plot.value.top])
})
const xTicks = computed(() => {
  const b = bounds.value
  if (!b) return []
  const count = width.value < 400 ? 2 : 4
  return timeTicks(b.t0, b.t1, count).map((t) => ({ t, label: formatTick(t, b.t1 - b.t0) }))
})
const lines = computed(() =>
  props.series.map((s, i) => {
    const runs = segments(s.points)
    return {
      key: s.key,
      label: s.label,
      color: `var(--series-${i + 1})`,
      paths: runs.filter((r) => r.length > 1).map((r) => linePath(r, x.value, y.value)),
      dots: runs.flatMap((r) => (r.length === 1 ? r : [])).map((p) => ({ cx: x.value(p.t), cy: y.value(p.v) })),
    }
  }),
)
const times = computed(() => timeline(props.series))
const hovered = computed(() => {
  if (hover.value === null) return null
  const t = times.value[hover.value]
  if (t === undefined) return null
  return {
    t,
    left: x.value(t),
    rows: props.series.map((s, i) => ({ key: s.key, label: s.label, value: valueAt(s, t), color: `var(--series-${i + 1})` })),
  }
})

function track(event: PointerEvent): void {
  if (!times.value.length) return
  const box = (event.currentTarget as SVGElement).getBoundingClientRect()
  const px = ((event.clientX - box.left) / (box.width || 1)) * width.value
  const t0 = bounds.value?.t0 ?? 0
  const t1 = bounds.value?.t1 ?? 0
  const t = t0 + ((px - plot.value.left) / Math.max(1, plot.value.right - plot.value.left)) * (t1 - t0)
  hover.value = nearest(times.value, t)
}

const show = (value: number | null): string => (value === null ? '—' : props.format(value))
</script>

<template>
  <figure ref="root" class="line-chart" :aria-label="title">
    <figcaption class="line-chart-head">
      <span class="line-chart-title">{{ title }}</span>
      <span v-if="series.length > 1" class="line-chart-legend">
        <span v-for="line in lines" :key="line.key" class="line-chart-key">
          <i :style="{ background: line.color }" />{{ line.label }}
        </span>
      </span>
    </figcaption>
    <p v-if="!bounds" class="muted line-chart-empty" :style="{ height: `${height}px` }">{{ empty }}</p>
    <div v-else class="line-chart-body">
      <svg
        :width="width"
        :height="height"
        :viewBox="`0 0 ${width} ${height}`"
        role="img"
        :aria-label="title"
        @pointermove="track"
        @pointerleave="hover = null"
      >
        <g class="line-chart-grid">
          <template v-for="tick in yTicks" :key="tick">
            <line :x1="plot.left" :x2="plot.right" :y1="y(tick)" :y2="y(tick)" />
            <text :x="plot.left - 6" :y="y(tick)" text-anchor="end" dominant-baseline="middle">{{ format(tick) }}</text>
          </template>
          <text
            v-for="(tick, i) in xTicks"
            :key="tick.t"
            :x="x(tick.t)"
            :y="height - 6"
            :text-anchor="i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'"
          >
            {{ tick.label }}
          </text>
        </g>
        <line
          v-if="hovered"
          class="line-chart-crosshair"
          :x1="hovered.left"
          :x2="hovered.left"
          :y1="plot.top"
          :y2="plot.bottom"
        />
        <g v-for="line in lines" :key="line.key" :data-series="line.key">
          <path v-for="(d, i) in line.paths" :key="i" class="line-chart-line" :d="d" :stroke="line.color" />
          <circle
            v-for="(dot, i) in line.dots"
            :key="`dot-${i}`"
            class="line-chart-dot"
            :cx="dot.cx"
            :cy="dot.cy"
            r="4"
            :fill="line.color"
          />
        </g>
        <template v-if="hovered">
          <template v-for="row in hovered.rows" :key="row.key">
            <circle
              v-if="row.value !== null"
              class="line-chart-dot"
              :cx="hovered.left"
              :cy="y(row.value)"
              r="4"
              :fill="row.color"
            />
          </template>
        </template>
      </svg>
      <div
        v-if="hovered"
        class="line-chart-tip"
        role="status"
        :style="{ left: `${hovered.left}px`, transform: hovered.left > width / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)' }"
      >
        <div class="muted">{{ formatDateTime(new Date(hovered.t).toISOString()) }}</div>
        <div v-for="row in hovered.rows" :key="row.key">
          <i :style="{ background: row.color }" />{{ row.label }} <strong>{{ show(row.value) }}</strong>
        </div>
      </div>
    </div>
    <details class="line-chart-table">
      <summary>数据表</summary>
      <table class="data-table">
        <thead>
          <tr>
            <th>时间</th>
            <th v-for="s in series" :key="s.key">{{ s.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in times" :key="t">
            <th scope="row">{{ formatDateTime(new Date(t).toISOString()) }}</th>
            <td v-for="s in series" :key="s.key">{{ show(valueAt(s, t)) }}</td>
          </tr>
        </tbody>
      </table>
    </details>
  </figure>
</template>
