<script setup lang="ts">
import { computed, ref } from 'vue'
import { getOpsSeries } from '../../api/admin'
import FilterSelect from '../FilterSelect.vue'
import StatusMessage from '../StatusMessage.vue'
import LineChart from '../charts/LineChart.vue'
import { formatCount } from '../../lib/format'
import { LIBRARY_METRICS, endpointMetric, formatPercent, metricSeries, opsMetrics, queueSeries } from '../../lib/opsCharts'
import { useResource } from '../../lib/resource'
import { RANGES, rangeFrom } from '../../lib/statSeries'

const props = defineProps<{ endpoints: string[] }>()
const range = ref<string>('7')
const library = ref<string>('videos')
const endpoint = ref<string>(props.endpoints[0] ?? '')

const { data, error, loading } = useResource(
  (signal) => getOpsSeries(opsMetrics(props.endpoints), { from: rangeFrom(range.value) }, signal),
  () => [range.value, props.endpoints.join(',')],
)

const libraryMetric = computed(() => LIBRARY_METRICS.find((m) => m.value === library.value) ?? LIBRARY_METRICS[0]!)
const libraryLines = computed(() => [metricSeries(data.value, libraryMetric.value.value, libraryMetric.value.label)])
const queueLines = computed(() => queueSeries(data.value))
const endpointOptions = computed(() => props.endpoints.map((e) => ({ value: e, label: e })))
const endpointLines = computed(() => [metricSeries(data.value, endpointMetric(endpoint.value), '成功率')])
</script>

<template>
  <section class="ops-charts" aria-label="趋势">
    <div class="admin-head">
      <h2>趋势</h2>
      <FilterSelect v-model="range" label="范围" :options="[...RANGES]" />
    </div>
    <StatusMessage :loading="loading && !data" :error="error" />
    <div v-if="data" class="admin-grid">
      <div class="panel">
        <FilterSelect v-model="library" label="库规模" :options="LIBRARY_METRICS" />
        <LineChart :title="libraryMetric.label" :series="libraryLines" :height="140" :format="libraryMetric.format" />
      </div>
      <div class="panel">
        <LineChart title="队列（排队 + 运行中）" :series="queueLines" :height="164" :format="formatCount" />
      </div>
      <div class="panel">
        <FilterSelect v-if="endpoints.length" v-model="endpoint" label="接口" :options="endpointOptions" />
        <LineChart :title="'接口成功率'" :series="endpointLines" :height="140" :format="formatPercent" />
        <p class="muted small">成功率计数保存在内存中，服务重启后曲线会出现断点。</p>
      </div>
    </div>
  </section>
</template>
