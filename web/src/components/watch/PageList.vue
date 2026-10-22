<script setup lang="ts">
import { computed } from 'vue'
import type { PageInfo } from '../../api/types'
import { formatDate, formatDuration } from '../../lib/format'
import { groupPages, trackSummary } from '../../lib/pages'

const props = defineProps<{ pages: PageInfo[]; selected: number | null }>()

const groups = computed(() => groupPages(props.pages))
</script>

<template>
  <section class="panel">
    <h2>分 P（{{ groups.length }}）</h2>
    <ol class="page-list">
      <li v-for="group in groups" :key="group.page_no" :class="{ active: group.page_no === selected }">
        <RouterLink
          v-if="group.current"
          :to="{ query: { p: String(group.page_no) } }"
          :aria-current="group.page_no === selected ? 'page' : undefined"
        >
          P{{ group.page_no }} {{ group.current.part_title }}
        </RouterLink>
        <span v-else>P{{ group.page_no }}</span>
        <span v-if="group.current" class="muted">
          {{ formatDuration(group.current.duration) }} · {{ trackSummary(group.current.media_tracks) }}
        </span>
        <ul v-if="group.previous.length" class="old-versions">
          <li v-for="old in group.previous" :key="old.cid" class="muted">
            旧版本 cid {{ old.cid }}<template v-if="old.part_title">「{{ old.part_title }}」</template>
            <template v-if="old.removed_at"> · {{ formatDate(old.removed_at) }} 被替换</template>
            · {{ trackSummary(old.media_tracks) }}
          </li>
        </ul>
      </li>
    </ol>
  </section>
</template>
