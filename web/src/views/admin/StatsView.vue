<script setup lang="ts">
import { computed } from 'vue'
import { getStats } from '../../api/admin'
import StatusMessage from '../../components/StatusMessage.vue'
import OpsCharts from '../../components/admin/OpsCharts.vue'
import { CIRCUIT_LABELS, JOB_STATUSES, diskThresholdText, formatRate, jobStatusLabel, priorityLabel, rateClass } from '../../lib/admin'
import { formatBytes, formatCount, formatDateTime } from '../../lib/format'
import { archiveLabel, remoteLabel } from '../../lib/labels'
import { useResource } from '../../lib/resource'

const { data, error, loading, reload } = useResource((signal) => getStats(signal))

const low = computed(() => data.value?.storage.disk.low ?? false)
const endpoints = computed(() => Object.entries(data.value?.endpoints ?? {}))
const queue = computed(() => Object.entries(data.value?.queue.by_priority ?? {}))
const counts = computed(() => {
  const lib = data.value?.library
  if (!lib) return []
  return [
    ['视频', lib.videos],
    ['分 P', lib.pages],
    ['媒体轨', lib.tracks],
    ['弹幕', lib.danmaku],
    ['评论', lib.comments],
  ] as const
})
</script>

<template>
  <section class="admin-page">
    <div class="admin-head">
      <h1>统计</h1>
      <button type="button" :disabled="loading" @click="reload">刷新</button>
    </div>
    <StatusMessage :loading="loading && !data" :error="error" />
    <template v-if="data">
      <p v-if="low" class="invalid-banner" role="alert">
        磁盘剩余空间不足（剩余 {{ formatBytes(data.storage.disk.free) }} / 共
        {{ formatBytes(data.storage.disk.total) }}，{{ diskThresholdText(data.storage.disk) }}），P1 视频下载已暂停
      </p>
      <p v-if="data.circuit.state !== 'closed'" class="invalid-banner" role="alert">
        API 熔断：{{ CIRCUIT_LABELS[data.circuit.state] }}{{ data.circuit.reason ? `（${data.circuit.reason}）` : '' }}，
        约 {{ Math.ceil(data.circuit.retry_in) }} 秒后重试。{{ data.circuit.notice }}
      </p>

      <div class="admin-grid">
        <div class="panel" aria-label="存储">
          <h2>存储</h2>
          <dl class="kv">
            <dt>媒体占用</dt>
            <dd>{{ formatBytes(data.storage.media_bytes) }}</dd>
            <dt>磁盘剩余</dt>
            <dd>
              <span :class="{ 'text-danger': low }">{{ formatBytes(data.storage.disk.free) }}</span>
              / {{ formatBytes(data.storage.disk.total) }}
            </dd>
            <template v-for="[label, value] in counts" :key="label">
              <dt>{{ label }}</dt>
              <dd>{{ formatCount(value) }}</dd>
            </template>
          </dl>
        </div>

        <div class="panel" aria-label="熔断与限流">
          <h2>熔断与限流</h2>
          <dl class="kv">
            <dt>熔断状态</dt>
            <dd data-testid="circuit-state">{{ CIRCUIT_LABELS[data.circuit.state] ?? data.circuit.state }}</dd>
            <dt>累计熔断</dt>
            <dd>{{ data.circuit.trips }} 次</dd>
            <dt>令牌桶速率</dt>
            <dd>{{ data.rate_limit.rps }} 次/秒（等待 {{ data.rate_limit.waiting }}）</dd>
            <dt>连续失败</dt>
            <dd>{{ data.jobs.failure_streak }}</dd>
            <template v-if="data.queue.worker?.paused.length">
              <dt>暂停原因</dt>
              <dd>{{ data.queue.worker.paused.join('、') }}</dd>
            </template>
          </dl>
        </div>

        <div class="panel" aria-label="归档状态">
          <h2>归档状态</h2>
          <dl class="kv">
            <template v-for="(n, s) in data.library.archive_status" :key="s">
              <dt>{{ archiveLabel(String(s)) }}</dt>
              <dd>{{ n }}</dd>
            </template>
            <template v-for="(n, s) in data.library.remote_status" :key="s">
              <template v-if="n">
                <dt>B 站{{ remoteLabel(String(s)) }}</dt>
                <dd>{{ n }}</dd>
              </template>
            </template>
          </dl>
        </div>
      </div>

      <OpsCharts :endpoints="endpoints.map(([name]) => name)" />

      <h2>队列长度</h2>
      <table class="data-table" aria-label="队列长度">
        <thead>
          <tr>
            <th>优先级</th>
            <th v-for="s in JOB_STATUSES" :key="s">{{ jobStatusLabel(s) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="[p, row] in queue" :key="p">
            <th scope="row">{{ priorityLabel(Number(p)) }}</th>
            <td v-for="s in JOB_STATUSES" :key="s">{{ row[s] ?? 0 }}</td>
          </tr>
        </tbody>
      </table>

      <h2>接口成功率</h2>
      <p v-if="!endpoints.length" class="muted">暂无接口调用。</p>
      <table v-else class="data-table" aria-label="接口成功率">
        <thead>
          <tr>
            <th>端点</th>
            <th>请求</th>
            <th>成功</th>
            <th>业务错误</th>
            <th>HTTP 错误</th>
            <th>风控</th>
            <th>成功率</th>
            <th>最近代码</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="[name, e] in endpoints" :key="name">
            <th scope="row">{{ name }}</th>
            <td>{{ e.total }}</td>
            <td>{{ e.ok }}</td>
            <td>{{ e.api_error }}</td>
            <td>{{ e.http_error }}</td>
            <td>{{ e.risk }}</td>
            <td :class="`rate-${rateClass(e.success_rate)}`">{{ formatRate(e.success_rate) }}</td>
            <td>{{ e.last_code ?? '—' }}</td>
          </tr>
        </tbody>
      </table>

      <template v-if="data.alerts.length">
        <h2>最近告警</h2>
        <ul class="plain-list">
          <li v-for="a in data.alerts" :key="`${a.key}-${a.at}`">
            <span class="muted">{{ formatDateTime(a.at) }}</span> {{ a.message }}
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>
