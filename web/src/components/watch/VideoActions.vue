<script setup lang="ts">
import { ref } from 'vue'
import type { JobAck, VideoDetail } from '../../api/types'
import { backfillHistory, deleteVideo, downloadVideo, fetchFullComments, rescueVideo } from '../../api/videos'
import { describeError } from '../../lib/resource'

const props = defineProps<{ video: VideoDetail }>()
const emit = defineEmits<{ deleted: [] }>()

const busy = ref(false)
const message = ref<string | null>(null)
const failure = ref<string | null>(null)
const dialog = ref<HTMLDialogElement | null>(null)
const withFiles = ref(false)
const confirming = ref(false)

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true
  message.value = failure.value = null
  try {
    await action()
  } catch (e) {
    failure.value = describeError(e)
  } finally {
    busy.value = false
  }
}

const queued = (label: string, job: JobAck): string =>
  job.created ? `已加入${label}队列（任务 #${job.id}）` : `${label}任务已在队列中（任务 #${job.id}）`

const download = () =>
  run(async () => {
    message.value = queued('下载', await downloadVideo(props.video.bvid))
  })

const rescue = () =>
  run(async () => {
    message.value = queued('抢救', await rescueVideo(props.video.bvid))
  })

const history = () =>
  run(async () => {
    message.value = queued('历史弹幕回填', await backfillHistory(props.video.bvid))
  })

const fullComments = () =>
  run(async () => {
    message.value = queued('全量评论', await fetchFullComments(props.video.bvid))
  })

function openDelete(): void {
  withFiles.value = false
  failure.value = null
  confirming.value = true
  dialog.value?.showModal()
}

const confirmDelete = () =>
  run(async () => {
    await deleteVideo(props.video.bvid, withFiles.value)
    dialog.value?.close()
    emit('deleted')
  })
</script>

<template>
  <div class="actions">
    <button type="button" :disabled="busy" @click="download">重新下载</button>
    <button type="button" :disabled="busy" @click="rescue">抢救</button>
    <button type="button" :disabled="busy" @click="history">回填历史弹幕</button>
    <button type="button" :disabled="busy" @click="fullComments">全量评论</button>
    <button type="button" class="danger" :disabled="busy" @click="openDelete">删除…</button>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="failure && !confirming" class="notice error" role="alert">{{ failure }}</p>
    <dialog ref="dialog" class="confirm" aria-labelledby="delete-title" @close="confirming = false">
      <form method="dialog" @submit.prevent="confirmDelete">
        <h2 id="delete-title">删除归档</h2>
        <p class="title-line">{{ video.title || video.bvid }}</p>
        <p class="muted">将删除该视频的元数据、弹幕、评论记录并取消其待执行任务，本地文件默认保留。</p>
        <p class="notice">
          视频会进入「不再同步」列表：收藏夹同步、自动下载与刷新都会跳过它，即使仍在收藏夹中也不会重新入库；
          可在管理页「不再同步」中移出。这与「远端已失效」不同，后者不会停止同步。
        </p>
        <label class="check">
          <input v-model="withFiles" type="checkbox" name="files" />
          同时删除已下载的文件
        </label>
        <p v-if="failure" class="notice error" role="alert">{{ failure }}</p>
        <div class="dialog-buttons">
          <button type="button" :disabled="busy" @click="dialog?.close()">取消</button>
          <button type="submit" class="danger" :disabled="busy">确认删除</button>
        </div>
      </form>
    </dialog>
  </div>
</template>
