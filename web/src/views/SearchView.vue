<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { searchContent } from '../api/search'
import type { SearchResult, SearchType } from '../api/types'
import Pager from '../components/Pager.vue'
import StatusMessage from '../components/StatusMessage.vue'
import HighlightText from '../components/search/HighlightText.vue'
import { formatCount, formatDuration, formatUnixTime } from '../lib/format'
import { useResource } from '../lib/resource'
import {
  SEARCH_PAGE_SIZE,
  commentLink,
  danmakuLink,
  danmakuSeconds,
  parseSearchQuery,
  toSearchQuery,
  type SearchState,
} from '../lib/search'

const TYPES: { value: SearchType; label: string }[] = [
  { value: 'danmaku', label: '弹幕' },
  { value: 'comment', label: '评论' },
]

const route = useRoute()
const router = useRouter()

const state = computed(() => parseSearchQuery(route.query))
const stateKey = computed(() => JSON.stringify(toSearchQuery(state.value)))

const { data, error, loading } = useResource<SearchResult | null>(
  (signal) => {
    const { q, type, page } = state.value
    return q ? searchContent({ q, type, page, page_size: SEARCH_PAGE_SIZE }, signal) : Promise.resolve(null)
  },
  stateKey,
)

const keyword = ref('')
watch(
  () => state.value.q,
  (q) => (keyword.value = q),
  { immediate: true },
)

function go(next: SearchState): void {
  void router.push({ name: 'search', query: toSearchQuery(next) })
}

const submit = (): void => go({ ...state.value, q: keyword.value.trim(), page: 1 })
const selectType = (type: SearchType): void => go({ ...state.value, type, page: 1 })

function goPage(page: number): void {
  go({ ...state.value, page })
  window.scrollTo({ top: 0 })
}
</script>

<template>
  <section class="search-page">
    <form class="search" role="search" @submit.prevent="submit">
      <input v-model="keyword" type="search" name="q" placeholder="搜索弹幕、评论内容" aria-label="关键词" />
      <button type="submit" class="primary">搜索</button>
    </form>
    <div class="sort-buttons search-types" role="group" aria-label="搜索类型">
      <button
        v-for="t in TYPES"
        :key="t.value"
        type="button"
        :aria-pressed="state.type === t.value"
        @click="selectType(t.value)"
      >
        {{ t.label }}
      </button>
    </div>
    <p v-if="!state.q" class="notice">输入关键词搜索已归档的弹幕或评论</p>
    <StatusMessage :loading="loading && !data" :error="error" />
    <template v-if="state.q && data">
      <p class="muted result-count" :aria-busy="loading">
        共 {{ data.total }}{{ data.total_capped ? '+' : '' }} 条{{ data.type === 'danmaku' ? '弹幕' : '评论' }}
      </p>
      <p v-if="!data.items.length" class="notice">没有匹配的内容</p>
      <ol v-if="data.type === 'danmaku'" class="search-results" aria-label="搜索结果">
        <li v-for="hit in data.items" :key="hit.dmid" class="search-hit">
          <RouterLink :to="danmakuLink(hit)" class="hit-content">
            <HighlightText :content="hit.content" :highlights="hit.highlights" />
          </RouterLink>
          <span class="muted hit-meta">
            {{ hit.title || hit.bvid }} · P{{ hit.page_no }} · {{ formatDuration(danmakuSeconds(hit)) }} · 发送于
            {{ formatUnixTime(hit.ctime) }}
          </span>
        </li>
      </ol>
      <ol v-else class="search-results" aria-label="搜索结果">
        <li v-for="hit in data.items" :key="hit.rpid" class="search-hit">
          <RouterLink :to="commentLink(hit)" class="hit-content">
            <HighlightText :content="hit.content" :highlights="hit.highlights" />
          </RouterLink>
          <span class="muted hit-meta">
            <span class="uname">{{ hit.uname || hit.mid || '—' }}</span> · {{ hit.title || hit.bvid }} · 赞
            {{ formatCount(hit.like) }} · {{ formatUnixTime(hit.ctime) }}
          </span>
        </li>
      </ol>
      <Pager :page="state.page" :page-size="SEARCH_PAGE_SIZE" :total="data.total" @go="goPage" />
    </template>
  </section>
</template>
