<script setup lang="ts">
import { computed, ref } from 'vue'
import type { StatSnapshot } from '../../api/types'
import { getStatSeries } from '../../api/videos'
import FilterSelect from '../FilterSelect.vue'
import StatusMessage from '../StatusMessage.vue'
import LineChart from '../charts/LineChart.vue'
import { formatCount } from '../../lib/format'
import { RANGES, rangeFrom, toSeries } from '../../lib/statSeries'
import { useResource } from '../../lib/resource'

type StatField = Exclude<keyof StatSnapshot, 'captured_at'>

const FIELDS: { value: StatField; label: string }[] = [
  { value: 'view', label: '播放' },
  { value: 'like', label: '点赞' },
  { value: 'coin', label: '投币' },
  { value: 'fav', label: '收藏' },
  { value: 'danmaku', label: '弹幕' },
  { value: 'reply', label: '评论' },
]

const props = defineProps<{ bvid: string }>()
const field = ref<StatField>('view')
const range = ref<string>('all')

const { data, error, loading } = useResource(
  (signal) => getStatSeries(props.bvid, { from: rangeFrom(range.value) }, signal),
  () => [props.bvid, range.value],
)

const label = computed(() => FIELDS.find((f) => f.value === field.value)?.label ?? field.value)
const series = computed(() => [toSeries(data.value?.items ?? [], field.value, label.value, (i) => i[field.value])])
</script>

<template>
  <section class="panel stat-chart" aria-label="统计曲线">
    <h2>统计曲线</h2>
    <div class="stat-chart-filters">
      <FilterSelect v-model="field" label="指标" :options="FIELDS" />
      <FilterSelect v-model="range" label="范围" :options="[...RANGES]" />
    </div>
    <StatusMessage :error="error" />
    <LineChart
      :title="data ? `${label}（${data.items.length} 次采样）` : label"
      :series="series"
      :format="formatCount"
      :empty="loading && !data ? '加载中…' : '暂无数据'"
    />
  </section>
</template>
