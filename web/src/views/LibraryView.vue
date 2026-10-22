<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { listLocalFolders, listVideos } from '../api/videos'
import Pager from '../components/Pager.vue'
import StatusMessage from '../components/StatusMessage.vue'
import LibraryFilters from '../components/library/LibraryFilters.vue'
import VideoCard from '../components/library/VideoCard.vue'
import {
  DEFAULT_FILTER,
  PAGE_SIZE,
  isFiltered,
  parseLibraryQuery,
  toApiQuery,
  toLibraryQuery,
  withFilter,
  type LibraryFilter,
} from '../lib/libraryQuery'
import { useResource } from '../lib/resource'

const route = useRoute()
const router = useRouter()

const filter = computed(() => parseLibraryQuery(route.query))
const queryKey = computed(() => JSON.stringify(toLibraryQuery(filter.value)))

const { data, error, loading } = useResource(
  (signal) => listVideos(toApiQuery(filter.value), signal),
  queryKey,
)
const folders = useResource((signal) => listLocalFolders(signal))

const search = ref('')
watch(
  () => filter.value.q,
  (q) => (search.value = q),
  { immediate: true },
)

const upName = computed(() => {
  const mid = filter.value.up
  const owner = data.value?.items.find((v) => v.owner.mid === mid)?.owner
  return owner?.name ?? String(mid)
})

function apply(next: LibraryFilter): void {
  void router.push({ name: 'library', query: toLibraryQuery(next) })
}

const change = (patch: Partial<LibraryFilter>): void => apply(withFilter(filter.value, patch))
const reset = (): void => apply({ ...DEFAULT_FILTER, sort: filter.value.sort, order: filter.value.order })

function goPage(page: number): void {
  apply({ ...filter.value, page })
  window.scrollTo({ top: 0 })
}
</script>

<template>
  <section class="library">
    <form class="search" role="search" @submit.prevent="change({ q: search.trim() })">
      <input v-model="search" type="search" name="q" placeholder="搜索标题、简介、标签、UP 主" aria-label="搜索" />
      <button type="submit" class="primary">搜索</button>
    </form>
    <LibraryFilters :filter="filter" :folders="folders.data.value?.folders ?? []" @change="change" @reset="reset" />
    <p v-if="filter.up !== null" class="chips">
      <span class="chip">
        UP 主：{{ upName }}
        <button type="button" class="link-button" aria-label="取消 UP 主筛选" @click="change({ up: null })">✕</button>
      </span>
    </p>
    <StatusMessage :loading="loading && !data" :error="error" />
    <template v-if="data">
      <p class="muted result-count" :aria-busy="loading">共 {{ data.total }} 个视频</p>
      <p v-if="!data.items.length" class="notice">{{ isFiltered(filter) ? '没有符合条件的视频' : '库中还没有视频' }}</p>
      <div class="video-grid">
        <VideoCard v-for="video in data.items" :key="video.bvid" :video="video" />
      </div>
      <Pager :page="filter.page" :page-size="PAGE_SIZE" :total="data.total" @go="goPage" />
    </template>
  </section>
</template>
