<script setup lang="ts">
import { computed } from 'vue'
import type { Folder } from '../../api/types'
import {
  ARCHIVE_STATUS_LABELS,
  CODEC_LABELS,
  INVALID_STATUSES,
  QUALITY_LABELS,
  REMOTE_STATUS_LABELS,
} from '../../lib/labels'
import type { LibraryFilter, SortField, SortOrder } from '../../lib/libraryQuery'
import FilterSelect, { type Option } from '../FilterSelect.vue'

const props = defineProps<{ filter: LibraryFilter; folders: Folder[] }>()
const emit = defineEmits<{ change: [patch: Partial<LibraryFilter>]; reset: [] }>()

const ALL: Option = { value: '', label: '全部' }
const DURATIONS: Option[] = [
  ALL,
  { value: '-300', label: '5 分钟以内' },
  { value: '300-1200', label: '5–20 分钟' },
  { value: '1200-3600', label: '20–60 分钟' },
  { value: '3600-', label: '1 小时以上' },
]
const SORTS: Option[] = [
  { value: 'fav_time', label: '收藏时间' },
  { value: 'pubdate', label: '发布时间' },
  { value: 'view', label: '播放量' },
  { value: 'duration', label: '时长' },
]
const ORDERS: Option[] = [
  { value: 'desc', label: '降序' },
  { value: 'asc', label: '升序' },
]

const entries = (labels: Record<string, string>): Option[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label }))

const remoteOptions: Option[] = [
  ALL,
  { value: 'normal', label: REMOTE_STATUS_LABELS.normal },
  { value: INVALID_STATUSES.join(','), label: '失效（全部）' },
  ...entries(REMOTE_STATUS_LABELS).filter((o) => o.value !== 'normal'),
]
const archiveOptions: Option[] = [ALL, ...entries(ARCHIVE_STATUS_LABELS)]
const qualityOptions: Option[] = [ALL, ...entries(QUALITY_LABELS)]
const codecOptions: Option[] = [ALL, ...entries(CODEC_LABELS)]

const folderOptions = computed<Option[]>(() => [
  ALL,
  ...props.folders.map((f) => ({ value: String(f.media_id), label: f.title || String(f.media_id) })),
])

const duration = computed(() =>
  props.filter.dur_min === null && props.filter.dur_max === null
    ? ''
    : `${props.filter.dur_min ?? ''}-${props.filter.dur_max ?? ''}`,
)

const optionalInt = (value: string): number | null => (value ? Number(value) : null)

function setDuration(value: string): void {
  const [min = '', max = ''] = value.split('-')
  emit('change', { dur_min: optionalInt(min), dur_max: optionalInt(max) })
}

const splitList = (value: string): string[] => (value ? value.split(',') : [])
</script>

<template>
  <form class="filters" @submit.prevent>
    <FilterSelect
      label="收藏夹"
      :model-value="filter.folder === null ? '' : String(filter.folder)"
      :options="folderOptions"
      @update:model-value="emit('change', { folder: optionalInt($event) })"
    />
    <FilterSelect
      label="B 站状态"
      :model-value="filter.remote_status.join(',')"
      :options="remoteOptions"
      @update:model-value="emit('change', { remote_status: splitList($event) })"
    />
    <FilterSelect
      label="归档状态"
      :model-value="filter.archive_status.join(',')"
      :options="archiveOptions"
      @update:model-value="emit('change', { archive_status: splitList($event) })"
    />
    <FilterSelect
      label="清晰度"
      :model-value="filter.qn === null ? '' : String(filter.qn)"
      :options="qualityOptions"
      @update:model-value="emit('change', { qn: optionalInt($event) })"
    />
    <FilterSelect
      label="编码"
      :model-value="filter.codec"
      :options="codecOptions"
      @update:model-value="emit('change', { codec: $event })"
    />
    <FilterSelect label="时长" :model-value="duration" :options="DURATIONS" @update:model-value="setDuration" />
    <label class="field">
      <span>收藏起</span>
      <input
        type="date"
        :value="filter.fav_from"
        :max="filter.fav_to || undefined"
        @change="emit('change', { fav_from: ($event.target as HTMLInputElement).value })"
      />
    </label>
    <label class="field">
      <span>收藏止</span>
      <input
        type="date"
        :value="filter.fav_to"
        :min="filter.fav_from || undefined"
        @change="emit('change', { fav_to: ($event.target as HTMLInputElement).value })"
      />
    </label>
    <FilterSelect
      label="排序"
      :model-value="filter.sort"
      :options="SORTS"
      @update:model-value="emit('change', { sort: $event as SortField })"
    />
    <FilterSelect
      label="顺序"
      :model-value="filter.order"
      :options="ORDERS"
      @update:model-value="emit('change', { order: $event as SortOrder })"
    />
    <button type="button" class="link-button reset" @click="emit('reset')">清除筛选</button>
  </form>
</template>
