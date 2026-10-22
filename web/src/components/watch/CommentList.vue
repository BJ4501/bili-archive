<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { listComments } from '../../api/player'
import type { CommentItem, CommentPage, CommentSort } from '../../api/types'
import { avatarInitial, commentSegments } from '../../lib/comments'
import { formatCount, formatDateTime } from '../../lib/format'
import { describeError } from '../../lib/resource'
import StatusMessage from '../StatusMessage.vue'

const props = defineProps<{ bvid: string }>()

const SORTS: { value: CommentSort; label: string }[] = [
  { value: 'hot', label: '热门' },
  { value: 'time', label: '最新' },
]

const sort = ref<CommentSort>('hot')
const items = shallowRef<CommentItem[]>([])
const meta = shallowRef<CommentPage | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
let controller: AbortController | null = null

async function load(reset: boolean): Promise<void> {
  controller?.abort()
  const current = (controller = new AbortController())
  const cursor = reset ? null : (meta.value?.next_cursor ?? null)
  loading.value = true
  error.value = null
  try {
    const page = await listComments(props.bvid, sort.value, cursor, current.signal)
    items.value = reset ? page.items : [...items.value, ...page.items]
    meta.value = page
  } catch (e) {
    if (!current.signal.aborted) error.value = describeError(e)
  } finally {
    if (controller === current) loading.value = false
  }
}

const unixTime = (seconds: number | null): string =>
  seconds === null ? '—' : formatDateTime(new Date(seconds * 1000).toISOString())

watch([() => props.bvid, sort], () => load(true), { immediate: true })
</script>

<template>
  <section class="panel comments" aria-labelledby="comments-title">
    <header class="comments-head">
      <h2 id="comments-title">评论</h2>
      <span v-if="meta" class="muted">
        已归档 {{ meta.stored }} / 共 {{ formatCount(meta.total) }}<template v-if="meta.partial">（不完整）</template>
        · 抓取于 {{ formatDateTime(meta.fetched_at) }}
      </span>
      <div class="sort-buttons" role="group" aria-label="评论排序">
        <button
          v-for="s in SORTS"
          :key="s.value"
          type="button"
          :aria-pressed="sort === s.value"
          @click="sort = s.value"
        >
          {{ s.label }}
        </button>
      </div>
    </header>
    <ol class="comment-list">
      <li v-for="c in items" :key="c.rpid" class="comment">
        <span class="avatar" aria-hidden="true">{{ avatarInitial(c.uname) }}</span>
        <div class="comment-body">
          <div class="comment-meta">
            <span class="uname">{{ c.uname || '匿名用户' }}</span>
            <span v-if="c.top" class="badge warn">置顶</span>
            <span v-if="c.up_like" class="badge ok">UP 赞过</span>
            <span v-if="c.up_reply" class="badge ok">UP 回复过</span>
          </div>
          <p class="comment-content">
            <template v-for="(seg, i) in commentSegments(c.content, c.emotes)" :key="i">
              <span v-if="seg.emote" class="emote">{{ seg.text }}</span>
              <template v-else>{{ seg.text }}</template>
            </template>
          </p>
          <p v-if="c.pictures.length" class="comment-pictures muted">
            <span v-for="(_, i) in c.pictures" :key="i">[图片]</span>
          </p>
          <div class="muted comment-foot">
            {{ unixTime(c.ctime) }} · 赞 {{ formatCount(c.like) }}<template v-if="c.reply_count">
              · 回复 {{ c.reply_count }}</template
            >
          </div>
        </div>
      </li>
    </ol>
    <StatusMessage :loading="loading" :error="error" />
    <p v-if="meta && !loading && !items.length" class="muted">暂无已归档评论</p>
    <button v-if="meta?.next_cursor && !loading" type="button" class="load-more" @click="load(false)">加载更多</button>
  </section>
</template>
