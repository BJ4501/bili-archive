<script setup lang="ts">
import { api } from '../api/client'
import type { VideoDetail } from '../api/types'
import StatusMessage from '../components/StatusMessage.vue'
import { useResource } from '../lib/resource'

const props = defineProps<{ bvid: string }>()

const { data, error, loading } = useResource(
  (signal) => api.get<VideoDetail>(`/api/videos/${encodeURIComponent(props.bvid)}`, {}, signal),
  () => props.bvid,
)
</script>

<template>
  <section>
    <StatusMessage :loading="loading" :error="error" />
    <article v-if="data" class="watch">
      <h1 class="video-heading">{{ data.title || data.bvid }}</h1>
      <p class="muted">
        <span>{{ data.owner.name ?? '' }}</span>
        <span class="badge">{{ data.remote_status }}</span>
        <span class="badge">{{ data.archive_status }}</span>
      </p>
      <p class="desc">{{ data.desc }}</p>
    </article>
  </section>
</template>
