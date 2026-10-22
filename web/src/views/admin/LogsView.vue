<script setup lang="ts">
import { computed, ref } from 'vue'
import { getLogs } from '../../api/admin'
import FilterSelect from '../../components/FilterSelect.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { LOG_LEVELS, localToIso } from '../../lib/admin'
import { useResource } from '../../lib/resource'

const level = ref('INFO')
const since = ref('')
const limit = ref('200')

const levelOptions = LOG_LEVELS.map((l) => ({ value: l, label: `${l} 及以上` }))
const limitOptions = ['100', '200', '500', '2000'].map((n) => ({ value: n, label: `${n} 条` }))

const query = computed(() => ({ level: level.value, since: localToIso(since.value), limit: Number(limit.value) }))
const { data, error, loading, reload } = useResource((signal) => getLogs(query.value, signal), query)

const formatTs = (ts: string): string => {
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString('zh-CN', { hour12: false })
}
const details = (extra: unknown): string => JSON.stringify(extra, null, 1)
</script>

<template>
  <section class="admin-page">
    <div class="admin-head">
      <h1>日志</h1>
      <button type="button" :disabled="loading" @click="reload">刷新</button>
    </div>
    <div class="filters">
      <FilterSelect v-model="level" label="级别" :options="levelOptions" />
      <label class="field">
        <span>起始时间</span>
        <input v-model="since" type="datetime-local" name="since" />
      </label>
      <FilterSelect v-model="limit" label="条数" :options="limitOptions" />
    </div>
    <StatusMessage :loading="loading && !data" :error="error" />
    <p v-if="data && !data.items.length" class="muted">没有符合条件的日志。</p>
    <table v-if="data?.items.length" class="data-table logs" aria-label="日志">
      <thead>
        <tr>
          <th>时间</th>
          <th>级别</th>
          <th>来源</th>
          <th>内容</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(entry, i) in data.items" :key="`${entry.ts}-${i}`" :class="`level-${entry.level.toLowerCase()}`">
          <td class="nowrap">{{ formatTs(entry.ts) }}</td>
          <td class="nowrap log-level">{{ entry.level }}</td>
          <td class="muted small">{{ entry.logger }}</td>
          <td class="cell-error">
            {{ entry.message }}
            <pre v-if="entry.extra" class="log-extra">{{ details(entry.extra) }}</pre>
            <pre v-if="entry.exc" class="log-extra">{{ entry.exc }}</pre>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
