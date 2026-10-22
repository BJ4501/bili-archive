<script setup lang="ts">
import { computed } from 'vue'
import type { VideoCard } from '../../api/types'
import { formatDate, formatDuration } from '../../lib/format'
import StatusBadges from '../StatusBadges.vue'

const props = defineProps<{ video: VideoCard }>()

const watch = computed(() => ({ name: 'watch', params: { bvid: props.video.bvid } }))
const coverSrc = computed(() => (props.video.cover ? `${props.video.cover}?w=320` : null))
</script>

<template>
  <article class="video-card" :data-bvid="video.bvid">
    <RouterLink :to="watch" class="cover" tabindex="-1" aria-hidden="true">
      <img v-if="coverSrc" :src="coverSrc" alt="" loading="lazy" decoding="async" width="320" height="200" />
      <span class="cover-length">{{ formatDuration(video.duration) }}</span>
      <span v-if="video.pages > 1" class="cover-pages">{{ video.pages }}P</span>
    </RouterLink>
    <div class="card-body">
      <RouterLink :to="watch" class="video-title">{{ video.title || video.bvid }}</RouterLink>
      <p class="card-meta">
        <RouterLink
          v-if="video.owner.mid !== null"
          :to="{ name: 'library', query: { up: String(video.owner.mid) } }"
          class="owner"
        >
          {{ video.owner.name ?? video.owner.mid }}
        </RouterLink>
        <span class="muted">收藏于 {{ formatDate(video.fav_time) }}</span>
        <span class="muted">{{ video.pages }} 个分 P</span>
      </p>
      <StatusBadges :remote="video.remote_status" :archive="video.archive_status" />
    </div>
  </article>
</template>
