<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { cancelJob, listJobs, retryJob, type Job } from '../../api/admin'
import ActionResult from '../../components/ActionResult.vue'
import FilterSelect from '../../components/FilterSelect.vue'
import Pager from '../../components/Pager.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { useAction } from '../../lib/action'
import { JOB_STATUSES, PRIORITIES, canCancel, canRetry, jobStatusLabel, priorityLabel } from '../../lib/admin'
import { formatDateTime } from '../../lib/format'
import { useResource } from '../../lib/resource'

const PAGE_SIZE = 50
const REFRESH_MS = 5000

const status = ref('')
const priority = ref('')
const page = ref(1)
const autoRefresh = ref(true)
const action = useAction()

const statusOptions = [
  { value: '', label: '全部' },
  { value: 'queued,running', label: '进行中' },
  ...JOB_STATUSES.map((s) => ({ value: s, label: jobStatusLabel(s) })),
]
const priorityOptions = [{ value: '', label: '全部' }, ...PRIORITIES.map((p) => ({ value: String(p), label: priorityLabel(p) }))]

const query = computed(() => ({
  status: status.value || undefined,
  priority: priority.value === '' ? undefined : Number(priority.value),
  page: page.value,
  page_size: PAGE_SIZE,
}))

watch([status, priority], () => (page.value = 1))
const { data, error, loading, reload } = useResource((signal) => listJobs(query.value, signal), query)

let timer: ReturnType<typeof setInterval> | null = null
watch(
  autoRefresh,
  (on) => {
    if (timer) clearInterval(timer)
    timer = on ? setInterval(() => void (action.busy.value || reload()), REFRESH_MS) : null
  },
  { immediate: true },
)
onBeforeUnmount(() => timer && clearInterval(timer))

const queueSummary = computed(() =>
  Object.entries(data.value?.counts ?? {}).map(([p, c]) => ({
    label: priorityLabel(Number(p)),
    queued: c.queued ?? 0,
    running: c.running ?? 0,
    failed: c.failed ?? 0,
  })),
)

const retry = (job: Job) =>
  action.run(async () => {
    await retryJob(job.id)
    await reload()
    return `任务 #${job.id} 已重新排队`
  })

const cancel = (job: Job) =>
  action.run(async () => {
    await cancelJob(job.id)
    await reload()
    return `任务 #${job.id} 已取消`
  })
</script>

<template>
  <section class="admin-page">
    <div class="admin-head">
      <h1>任务队列</h1>
      <label class="check">
        <input v-model="autoRefresh" type="checkbox" />
        自动刷新
      </label>
      <button type="button" :disabled="loading" @click="reload">刷新</button>
    </div>

    <ul class="plain-list queue-chips" aria-label="队列概况">
      <li v-for="s in queueSummary" :key="s.label" class="chip">
        {{ s.label }}：排队 {{ s.queued }} · 运行 {{ s.running }} · 失败 {{ s.failed }}
      </li>
    </ul>

    <div class="filters">
      <FilterSelect v-model="status" label="状态" :options="statusOptions" />
      <FilterSelect v-model="priority" label="优先级" :options="priorityOptions" />
    </div>

    <StatusMessage :loading="loading && !data" :error="error" />
    <ActionResult :message="action.message.value" :failure="action.failure.value" />

    <p v-if="data && !data.items.length" class="muted">没有符合条件的任务。</p>
    <table v-if="data?.items.length" class="data-table" aria-label="任务列表">
      <thead>
        <tr>
          <th>#</th>
          <th>类型</th>
          <th>目标</th>
          <th>优先级</th>
          <th>状态</th>
          <th>尝试</th>
          <th>下次运行</th>
          <th>错误</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="job in data.items" :key="job.id" :data-job-id="job.id">
          <td>{{ job.id }}</td>
          <td>{{ job.type }}</td>
          <td class="cell-title">{{ job.payload.bvid ?? job.target }}</td>
          <td class="nowrap">{{ priorityLabel(job.priority) }}</td>
          <td class="nowrap" data-testid="job-status">{{ jobStatusLabel(job.status) }}</td>
          <td>{{ job.attempts }}</td>
          <td class="nowrap">{{ formatDateTime(job.next_run_at) }}</td>
          <td class="cell-error">{{ job.error ?? '' }}</td>
          <td class="nowrap">
            <button v-if="canRetry(job.status)" type="button" :disabled="action.busy.value" @click="retry(job)">
              重试
            </button>
            <button
              v-if="canCancel(job.status)"
              type="button"
              class="danger"
              :disabled="action.busy.value"
              @click="cancel(job)"
            >
              取消
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager v-if="data" :page="data.page" :page-size="data.page_size" :total="data.total" @go="page = $event" />
  </section>
</template>
