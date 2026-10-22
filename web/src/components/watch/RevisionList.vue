<script setup lang="ts">
import type { Revision } from '../../api/types'
import { formatDateTime } from '../../lib/format'

defineProps<{ revisions: Revision[] }>()
</script>

<template>
  <section class="panel">
    <h2>版本（{{ revisions.length }}）</h2>
    <table class="revisions">
      <thead>
        <tr>
          <th>抓取时间</th>
          <th>标题</th>
          <th>来源</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="revision in revisions" :key="revision.id">
          <td class="nowrap">{{ formatDateTime(revision.captured_at) }}</td>
          <td class="video-title">{{ revision.title || '—' }}</td>
          <td>{{ revision.source ?? '—' }}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
