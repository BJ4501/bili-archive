// F-US-12: what the badge says about the current page.

import type { Play } from '../../shared/bridge'
import type { LookupState } from '../state'

export type Source = 'unconfigured' | 'off' | 'pending' | 'nas' | 'bili' | 'error'

export interface StatusInput {
  configured: boolean
  takeover: 'auto' | 'off'
  bvid: string | null
  bypass: boolean
  lookup: LookupState
  play: Play | null
  invalid: boolean
  injected: boolean | null
  late: boolean
  scriptsInDom: number
}

export interface StatusView {
  source: Source
  label: string
  warnings: string[]
  title: string
}

export const WARN_INJECT = '页面脚本注入失败（可能被 CSP 拦截）'
export const WARN_LATE = '接管可能不完整'
export const WARN_INVALID = 'NAS 响应结构校验失败，已透传'
export const WARN_BYPASS = '本页已切换为 B 站源（菜单“本页恢复 NAS 接管”可恢复）'

type Origin = { source: Source; label: string; detail: string }

function fallbackOf(play: Play): Origin | null {
  switch (play.reason) {
    case 'timeout':
      return { source: 'bili', label: 'B 站', detail: 'NAS 查询超时，本次使用 B 站源' }
    case 'invalid':
      return { source: 'bili', label: 'B 站', detail: WARN_INVALID }
    case 'error':
      return { source: 'error', label: 'B 站', detail: 'NAS 请求失败，本次使用 B 站源' }
    case 'nomedia':
    case 'missing':
      return { source: 'bili', label: 'B 站', detail: `${play.bvid} 本 P 没有本地媒体` }
    case 'archived':
      return null
  }
}

function sourceOf(input: StatusInput): Origin {
  if (!input.configured) return { source: 'unconfigured', label: '未配置', detail: '在菜单“设置”中填写 NAS 地址和 Token' }
  if (input.takeover === 'off') return { source: 'off', label: 'B 站', detail: '接管已关闭' }
  if (input.bvid && input.bypass) return { source: 'bili', label: 'B 站', detail: WARN_BYPASS }
  const lookup = input.lookup
  if (!input.bvid || !lookup) return { source: 'bili', label: 'B 站', detail: '本页不是可识别的视频页' }
  switch (lookup.state) {
    case 'pending':
      return { source: 'pending', label: '查询中', detail: `正在向 NAS 查询 ${input.bvid}` }
    case 'archived': {
      const play = input.play?.bvid === input.bvid ? input.play : null
      const fallback = play && play.source === 'bili' ? fallbackOf(play) : null
      return fallback ?? { source: 'nas', label: 'NAS', detail: `${input.bvid} 已收录` }
    }
    case 'missing':
      return { source: 'bili', label: 'B 站', detail: `${input.bvid} NAS 未收录` }
    case 'error':
      return { source: 'error', label: 'B 站', detail: `NAS 出错：${lookup.message}` }
  }
}

export function statusView(input: StatusInput): StatusView {
  const { source, label, detail } = sourceOf(input)
  const warnings: string[] = []
  if (input.injected === false) warnings.push(WARN_INJECT)
  if (input.late) warnings.push(WARN_LATE)
  if (input.invalid) warnings.push(WARN_INVALID)
  const lines = [`来源：${label}`, detail, ...warnings, `注入时 document.scripts.length = ${input.scriptsInDom}`]
  return { source, label, warnings, title: lines.join('\n') }
}
