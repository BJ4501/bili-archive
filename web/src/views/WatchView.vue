<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getVideo } from '../api/videos'
import StatusMessage from '../components/StatusMessage.vue'
import PageList from '../components/watch/PageList.vue'
import RevisionList from '../components/watch/RevisionList.vue'
import VideoActions from '../components/watch/VideoActions.vue'
import VideoInfo from '../components/watch/VideoInfo.vue'
import { useResource } from '../lib/resource'

const props = defineProps<{ bvid: string }>()
const route = useRoute()
const router = useRouter()

const { data, error, loading } = useResource(
  (signal) => getVideo(props.bvid, signal),
  () => props.bvid,
)

const selectedPage = computed<number | null>(() => {
  const pages = data.value?.pages.filter((p) => p.removed_at === null) ?? []
  const wanted = Number(route.query.p)
  return pages.find((p) => p.page_no === wanted)?.page_no ?? pages[0]?.page_no ?? null
})

function onDeleted(): void {
  void router.replace({ name: 'library' })
}
</script>

<template>
  <section>
    <StatusMessage :loading="loading" :error="error" />
    <article v-if="data" class="watch">
      <VideoInfo :video="data" />
      <VideoActions :video="data" @deleted="onDeleted" />
      <div class="watch-panels">
        <PageList :pages="data.pages" :selected="selectedPage" />
        <RevisionList :revisions="data.revisions" />
      </div>
    </article>
  </section>
</template>
