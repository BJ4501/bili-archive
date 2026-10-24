<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getVideo } from '../api/videos'
import StatusMessage from '../components/StatusMessage.vue'
import VideoPlayer from '../components/player/VideoPlayer.vue'
import CommentList from '../components/watch/CommentList.vue'
import PageList from '../components/watch/PageList.vue'
import RevisionList from '../components/watch/RevisionList.vue'
import StatChart from '../components/watch/StatChart.vue'
import VideoActions from '../components/watch/VideoActions.vue'
import VideoInfo from '../components/watch/VideoInfo.vue'
import { groupPages } from '../lib/pages'
import { selectPage } from '../lib/player/tracks'
import { useResource } from '../lib/resource'
import { parseStartTime } from '../lib/watchLinks'

const props = defineProps<{ bvid: string }>()
const route = useRoute()
const router = useRouter()

const { data, error, loading } = useResource(
  (signal) => getVideo(props.bvid, signal),
  () => props.bvid,
)

const selection = computed(() => selectPage(groupPages(data.value?.pages ?? []), route.query.p, route.query.cid))

const player = ref<InstanceType<typeof VideoPlayer> | null>(null)

function seekFromQuery(): void {
  const start = parseStartTime(route.query.t)
  if (start === null) return
  player.value?.seekTo(start)
  void router.replace({ query: { ...route.query, t: undefined }, hash: route.hash })
}

watch(data, async (video) => {
  if (!video || !route.hash) return
  await nextTick()
  document.getElementById(decodeURIComponent(route.hash.slice(1)))?.scrollIntoView()
})

function selectVersion(cid: string): void {
  const group = selection.value?.group
  if (!group) return
  const query = { ...route.query, p: String(group.page_no), cid: group.current?.cid === cid ? undefined : cid }
  void router.replace({ query })
}

function onDeleted(): void {
  void router.replace({ name: 'library' })
}
</script>

<template>
  <section>
    <StatusMessage :loading="loading" :error="error" />
    <article v-if="data" class="watch">
      <VideoPlayer
        v-if="selection"
        ref="player"
        :key="selection.page.cid"
        :page="selection.page"
        :group="selection.group"
        @version="selectVersion"
        @loaded="seekFromQuery"
      />
      <VideoInfo :video="data" />
      <VideoActions :video="data" @deleted="onDeleted" />
      <div class="watch-panels">
        <PageList :pages="data.pages" :selected="selection?.group.page_no ?? null" :cid="selection?.page.cid ?? null" />
        <RevisionList :revisions="data.revisions" />
      </div>
      <StatChart :bvid="data.bvid" />
      <CommentList :bvid="data.bvid" />
    </article>
  </section>
</template>
