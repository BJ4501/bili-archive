<script setup lang="ts">
import { ref } from 'vue'
import { addFolder, listFolders, patchFolder, syncFolder, type AdminFolder, type FolderPatch } from '../../api/admin'
import ActionResult from '../../components/ActionResult.vue'
import QualitySelect from '../../components/admin/QualitySelect.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { useAction } from '../../lib/action'
import { formatDateTime } from '../../lib/format'
import { useResource } from '../../lib/resource'

const { data, error, loading, reload } = useResource((signal) => listFolders(false, signal))
const action = useAction()

const folderName = (f: AdminFolder): string => f.title || String(f.media_id)

const refreshRemote = () =>
  action.run(async () => {
    data.value = await listFolders(true)
    return '已从 B 站刷新收藏夹列表'
  })

function replaceFolder(folder: AdminFolder): void {
  if (!data.value) return
  data.value = { ...data.value, folders: data.value.folders.map((f) => (f.media_id === folder.media_id ? folder : f)) }
}

const update = (folder: AdminFolder, patch: FolderPatch) =>
  action.run(async () => {
    const result = await patchFolder(folder.media_id, patch)
    const { job, full_comment_jobs: fullJobs, ...updated } = result
    replaceFolder(updated)
    const suffix = job ? `，已加入同步任务 #${job.id}` : ''
    const full = fullJobs === undefined ? '' : `，新排入 ${fullJobs} 个全量评论任务（P4）`
    return `已更新「${folderName(updated)}」${suffix}${full}`
  })

const sync = (folder: AdminFolder, full: boolean) =>
  action.run(async () => {
    const job = await syncFolder(folder.media_id, full)
    return `「${folderName(folder)}」已加入${full ? '全量' : ''}同步任务 #${job.id}`
  })

const mediaId = ref('')
const monitorNew = ref(true)
const addAction = useAction()

const add = () =>
  addAction.run(async () => {
    const id = mediaId.value.trim()
    if (!/^[1-9]\d*$/.test(id)) throw new Error('media_id 应为正整数')
    const result = await addFolder(Number(id), monitorNew.value)
    mediaId.value = ''
    await reload()
    return `已添加「${folderName(result)}」${result.job ? `，已加入同步任务 #${result.job.id}` : ''}`
  })
</script>

<template>
  <section class="admin-page">
    <div class="admin-head">
      <h1>收藏夹</h1>
      <button type="button" :disabled="action.busy.value" @click="refreshRemote">从 B 站刷新列表</button>
    </div>
    <StatusMessage :loading="loading && !data" :error="error" />
    <ul v-if="data?.notices.length" class="plain-list" aria-label="提示">
      <li v-for="n in data.notices" :key="n" class="notice warn-text">{{ n }}</li>
    </ul>
    <ActionResult :message="action.message.value" :failure="action.failure.value" />

    <form class="inline-form" aria-label="添加收藏夹" @submit.prevent="add">
      <label class="field">
        <span>media_id</span>
        <input v-model="mediaId" name="media_id" inputmode="numeric" placeholder="收藏夹 ID" />
      </label>
      <label class="check">
        <input v-model="monitorNew" type="checkbox" />
        立即监控
      </label>
      <button type="submit" class="primary" :disabled="addAction.busy.value">添加</button>
    </form>
    <ActionResult :message="addAction.message.value" :failure="addAction.failure.value" />

    <p v-if="data && !data.folders.length" class="muted">还没有收藏夹。</p>
    <table v-if="data?.folders.length" class="data-table" aria-label="收藏夹列表">
      <thead>
        <tr>
          <th>收藏夹</th>
          <th>视频</th>
          <th>上次同步</th>
          <th>监控</th>
          <th>清晰度策略</th>
          <th>全量评论</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="f in data.folders" :key="f.media_id" :data-media-id="f.media_id">
          <th scope="row">
            <span class="cell-title">{{ folderName(f) }}</span>
            <span class="muted small"> #{{ f.media_id }}</span>
            <span v-if="f.listed === false" class="badge warn">已不在 B 站列表</span>
          </th>
          <td>{{ f.items }} / {{ f.media_count ?? '—' }}</td>
          <td class="nowrap">{{ formatDateTime(f.last_synced_at) }}</td>
          <td>
            <input
              type="checkbox"
              :checked="f.monitored"
              :aria-label="`监控 ${folderName(f)}`"
              :disabled="action.busy.value"
              @change="update(f, { monitored: ($event.target as HTMLInputElement).checked })"
            />
          </td>
          <td>
            <QualitySelect
              :model-value="f.quality_policy ?? ''"
              :label="`清晰度策略 ${folderName(f)}`"
              inherit-label="跟随全局设置"
              :disabled="action.busy.value"
              @update:model-value="update(f, { quality_policy: $event || null })"
            />
          </td>
          <td>
            <input
              type="checkbox"
              :checked="f.full_comment_mode"
              :aria-label="`全量评论 ${folderName(f)}`"
              :disabled="action.busy.value"
              @change="update(f, { full_comment_mode: ($event.target as HTMLInputElement).checked })"
            />
          </td>
          <td class="nowrap">
            <button type="button" :disabled="action.busy.value" @click="sync(f, false)">立即同步</button>
            <button type="button" :disabled="action.busy.value" @click="sync(f, true)">全量同步</button>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
