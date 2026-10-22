// F-US-12: what the badge says about the current page.

import type { LookupState } from '../state'

export type Source = 'unconfigured' | 'off' | 'pending' | 'nas' | 'bili' | 'error'

export interface StatusInput {
  configured: boolean
  takeover: 'auto' | 'off'
  bvid: string | null
  lookup: LookupState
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

function sourceOf(input: StatusInput): { source: Source; label: string; detail: string } {
  if (!input.configured) return { source: 'unconfigured', label: '未配置', detail: '在菜单“设置”中填写 NAS 地址和 Token' }
  if (input.takeover === 'off') return { source: 'off', label: 'B 站', detail: '接管已关闭' }
  const lookup = input.lookup
  if (!input.bvid || !lookup) return { source: 'bili', label: 'B 站', detail: '本页不是可识别的视频页' }
  switch (lookup.state) {
    case 'pending':
      return { source: 'pending', label: '查询中', detail: `正在向 NAS 查询 ${input.bvid}` }
    case 'archived':
      return { source: 'nas', label: 'NAS', detail: `${input.bvid} 已收录` }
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
  const lines = [`来源：${label}`, detail, ...warnings, `注入时 document.scripts.length = ${input.scriptsInDom}`]
  return { source, label, warnings, title: lines.join('\n') }
}
