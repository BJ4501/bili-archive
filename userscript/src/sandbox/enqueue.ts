// F-US-12: "加入下载" for a video NAS has not archived (POST /compat/enqueue, needs us:enqueue).

import { NasError, type NasClient } from './nas'

export interface EnqueueOutcome {
  ok: boolean
  text: string
}

interface Job {
  id: number
  status: string
  created: boolean
}

export const ENQUEUE_FORBIDDEN = '权限不足：当前 Token 没有 us:enqueue 权限，请在 NAS 后台创建带“加入下载”权限的 Token'

export async function enqueue(nas: Pick<NasClient, 'json'>, bvid: string): Promise<EnqueueOutcome> {
  try {
    const envelope = await nas.json<Job>('/compat/enqueue', { bvid }, 'POST')
    if (!envelope) return { ok: false, text: '加入下载失败：NAS 返回 404' }
    const job = envelope.data
    return {
      ok: true,
      text: job.created ? `已加入下载队列（任务 #${job.id}）` : `已在下载队列中（任务 #${job.id}，${job.status}）`,
    }
  } catch (error) {
    if (error instanceof NasError && error.status === 403) return { ok: false, text: ENQUEUE_FORBIDDEN }
    return { ok: false, text: `加入下载失败：${error instanceof Error ? error.message : String(error)}` }
  }
}
