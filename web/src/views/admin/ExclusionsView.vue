<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { listSyncExclusions, removeSyncExclusion, type SyncExclusion } from '../../api/admin'
import ActionResult from '../../components/ActionResult.vue'
import Pager from '../../components/Pager.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { useAction } from '../../lib/action'
import { unexcludedMessage } from '../../lib/admin'
import { formatDateTime } from '../../lib/format'
import { useResource } from '../../lib/resource'

const PAGE_SIZE = 30

const draft = ref('')
const q = ref('')
const page = ref(1)
const action = useAction()

const query = computed(() => ({ q: q.value || undefined, page: page.value, page_size: PAGE_SIZE }))
watch(q, () => (page.value = 1))
const { data, error, loading, reload } = useResource((signal) => listSyncExclusions(query.value, signal), query)

const label = (item: SyncExclusion): string => item.title || item.bvid

const remove = (item: SyncExclusion) => {
  if (!window.confirm(`将「${label(item)}」移出不再同步列表？仍在监控收藏夹中时会立即重新抢救。`)) return
  return action.run(async () => {
    const result = await removeSyncExclusion(item.aid)
    await reload()
    return unexcludedMessage(label(item), result)
  })
}
</script>

<template>
  <section class="admin-page">
    <h1>不再同步</h1>
    <p class="muted">
      手动删除的视频会记录在这里，收藏夹同步、自动下载与刷新、重建索引都会跳过它们。远端已失效的视频不会出现在此列表。
    </p>

    <form class="inline-form" role="search" aria-label="搜索不再同步列表" @submit.prevent="q = draft.trim()">
      <input v-model="draft" type="search" name="q" placeholder="标题或 BV 号" aria-label="标题或 BV 号" />
      <button type="submit">搜索</button>
    </form>

    <StatusMessage :loading="loading && !data" :error="error" />
    <ActionResult :message="action.message.value" :failure="action.failure.value" />
    <table v-if="data?.items.length" class="data-table" aria-label="不再同步列表">
      <thead>
        <tr>
          <th>标题</th>
          <th>BV 号</th>
          <th>删除时间</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in data.items" :key="item.aid" :data-aid="item.aid">
          <th scope="row" class="cell-title">{{ item.title || '（无标题快照）' }}</th>
          <td class="nowrap">{{ item.bvid }}</td>
          <td class="nowrap">{{ formatDateTime(item.created_at) }}</td>
          <td>
            <button type="button" :disabled="action.busy.value" @click="remove(item)">移出</button>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-else-if="data" class="muted">{{ q ? '没有匹配的条目。' : '列表为空。' }}</p>
    <Pager v-if="data" :page="data.page" :page-size="data.page_size" :total="data.total" @go="page = $event" />
  </section>
</template>
