import { describe, expect, it, vi } from 'vitest'
import { ENQUEUE_FORBIDDEN, enqueue } from '../src/sandbox/enqueue'
import { NasError } from '../src/sandbox/nas'

const BVID = 'BV1xx411c7mQ'

describe('enqueue', () => {
  it('posts the bvid and reports new and existing jobs', async () => {
    const json = vi
      .fn()
      .mockResolvedValueOnce({ code: 0, message: '0', data: { id: 7, status: 'queued', created: true } })
      .mockResolvedValueOnce({ code: 0, message: '0', data: { id: 7, status: 'running', created: false } })
    expect(await enqueue({ json }, BVID)).toEqual({ ok: true, text: '已加入下载队列（任务 #7）' })
    expect(await enqueue({ json }, BVID)).toEqual({ ok: true, text: '已在下载队列中（任务 #7，running）' })
    expect(json).toHaveBeenCalledWith('/compat/enqueue', { bvid: BVID }, 'POST')
  })

  it('explains a token without us:enqueue and other failures', async () => {
    const forbidden = vi.fn().mockRejectedValue(new NasError(403, 'Token 权限不足'))
    expect(await enqueue({ json: forbidden }, BVID)).toEqual({ ok: false, text: ENQUEUE_FORBIDDEN })
    const revoked = vi.fn().mockRejectedValue(new NasError(401, 'Token 无效或已撤销'))
    expect(await enqueue({ json: revoked }, BVID)).toEqual({ ok: false, text: '加入下载失败：Token 无效或已撤销' })
  })
})
