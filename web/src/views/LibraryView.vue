<script setup lang="ts">
import { api } from '../api/client'
import type { VideoList } from '../api/types'
import StatusMessage from '../components/StatusMessage.vue'
import { useResource } from '../lib/resource'

const { data, error, loading } = useResource((signal) =>
  api.get<VideoList>('/api/videos', { page: 1 }, signal),
)
</script>

<template>
  <section>
    <h1>库</h1>
    <StatusMessage :loading="loading" :error="error" />
    <template v-if="data">
      <p class="muted">共 {{ data.total }} 个视频</p>
      <ul class="video-list">
        <li v-for="video in data.items" :key="video.bvid">
          <RouterLink :to="{ name: 'watch', params: { bvid: video.bvid } }" class="video-title">
            {{ video.title || video.bvid }}
          </RouterLink>
          <span class="muted">{{ video.owner.name ?? '' }}</span>
          <span class="badge">{{ video.remote_status }}</span>
          <span class="badge">{{ video.archive_status }}</span>
        </li>
      </ul>
    </template>
  </section>
</template>
