<script setup lang="ts">
import { computed } from 'vue'
import type { VideoDetail } from '../../api/types'
import { formatCount, formatDateTime, formatDuration } from '../../lib/format'
import { remoteLabel } from '../../lib/labels'
import StatusBadges from '../StatusBadges.vue'

const props = defineProps<{ video: VideoDetail }>()

const STAT_FIELDS = [
  ['view', '播放'],
  ['like', '点赞'],
  ['coin', '投币'],
  ['fav', '收藏'],
  ['danmaku', '弹幕'],
  ['reply', '评论'],
] as const

const invalid = computed(() => props.video.remote_status !== 'normal')
const activeFolders = computed(() => props.video.folders.filter((f) => f.unfavorited_at === null))
</script>

<template>
  <header class="video-info">
    <p v-if="invalid" class="notice error invalid-banner" role="status">
      B 站上已失效（{{ remoteLabel(video.remote_status) }}），以下为本地归档内容
    </p>
    <h1 class="video-heading">{{ video.title || video.bvid }}</h1>
    <p class="info-line">
      <RouterLink
        v-if="video.owner.mid !== null"
        :to="{ name: 'library', query: { up: String(video.owner.mid) } }"
        class="owner"
      >
        {{ video.owner.name ?? video.owner.mid }}
      </RouterLink>
      <span class="muted">发布于 {{ formatDateTime(video.pubdate) }}</span>
      <span class="muted">时长 {{ formatDuration(video.duration) }}</span>
      <a :href="video.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{{ video.bvid }} 原链接</a>
      <StatusBadges :remote="video.remote_status" :archive="video.archive_status" />
    </p>
    <p v-if="video.incomplete_reason" class="notice">未完整归档：{{ video.incomplete_reason }}</p>
    <dl v-if="video.stat" class="stats" :title="`快照于 ${formatDateTime(video.stat.captured_at)}`">
      <div v-for="[key, label] in STAT_FIELDS" :key="key">
        <dt>{{ label }}</dt>
        <dd>{{ formatCount(video.stat[key]) }}</dd>
      </div>
      <div class="muted">
        <dt>统计时间</dt>
        <dd>{{ formatDateTime(video.stat.captured_at) }}</dd>
      </div>
    </dl>
    <ul v-if="video.tags?.length" class="tags" aria-label="标签">
      <li v-for="tag in video.tags" :key="tag" class="tag">{{ tag }}</li>
    </ul>
    <p v-if="video.desc" class="desc">{{ video.desc }}</p>
    <p v-if="activeFolders.length" class="muted">
      收藏夹：
      <template v-for="(folder, i) in activeFolders" :key="folder.media_id">
        <span v-if="i">、</span>
        <RouterLink :to="{ name: 'library', query: { folder: String(folder.media_id) } }">
          {{ folder.title || folder.media_id }}
        </RouterLink>
      </template>
    </p>
  </header>
</template>
