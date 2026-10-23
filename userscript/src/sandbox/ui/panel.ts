// F-US-2: settings panel. The stored token is never written back into the form.

import { applyForm, type Config } from '../config'
import { h, setText } from './dom'

export const USER_SCRIPTS_HINT =
  'Chrome（MV3）需要在“扩展程序 → Tampermonkey → 详情”中打开“允许用户脚本”，否则脚本不会运行。'

function closeOthers(root: ShadowRoot, className: string): void {
  root.querySelectorAll(`.${className}`).forEach((el) => el.remove())
}

export function openSettings(root: ShadowRoot, current: Config, save: (config: Config) => void): void {
  closeOthers(root, 'panel')
  const baseUrl = h('input', { type: 'url', name: 'baseUrl', placeholder: 'http://192.168.1.10:8686' })
  baseUrl.value = current.baseUrl
  const token = h('input', {
    type: 'password',
    name: 'token',
    autocomplete: 'off',
    placeholder: current.token ? '已设置（留空保持不变）' : '未设置',
  })
  const clearToken = h('input', { type: 'checkbox', name: 'clearToken' })
  const mode = h(
    'select',
    { name: 'mode' },
    h('option', { value: 'proxy' }, 'proxy（推荐，经脚本管理器代拉）'),
    h('option', { value: 'direct' }, 'direct（NAS 需 HTTPS 且允许本地网络访问）'),
  )
  mode.value = current.mode
  const takeover = h('select', { name: 'takeover' }, h('option', { value: 'auto' }, '自动'), h('option', { value: 'off' }, '关闭'))
  takeover.value = current.takeover
  const workerHook = h('input', { type: 'checkbox', name: 'workerHook' })
  workerHook.checked = current.workerHook
  const chunkMB = h('input', { type: 'text', name: 'chunkMB', inputmode: 'numeric' })
  chunkMB.value = String(current.chunkMB)
  const msg = h('p', { class: 'msg', role: 'status' })
  const saveButton = h('button', { type: 'submit' }, '保存')
  const closeButton = h('button', { type: 'button' }, '关闭')
  const form = h(
    'form',
    { class: 'card panel', 'aria-label': 'Bili-Archive 设置', novalidate: true },
    h('h2', {}, 'Bili-Archive 设置'),
    h('label', {}, 'NAS 服务地址', baseUrl),
    h('label', {}, 'API Token', token),
    h('label', { class: 'inline' }, clearToken, '清除已保存的 Token'),
    h('p', { class: 'hint' }, '在 NAS 后台“脚本 Token”中创建，需要 us:read（加入下载还需 us:enqueue）。'),
    h('label', {}, '媒体模式', mode),
    h('label', {}, '接管', takeover),
    h('label', { class: 'inline' }, workerHook, 'Worker hook（拦截 Worker 内的分段请求）'),
    h('label', {}, '代拉分块（MB，proxy 模式）', chunkMB),
    h('p', { class: 'hint' }, USER_SCRIPTS_HINT),
    msg,
    h('div', { class: 'actions' }, closeButton, saveButton),
  )
  closeButton.addEventListener('click', () => form.remove())
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const result = applyForm(current, {
      baseUrl: baseUrl.value,
      token: token.value,
      clearToken: clearToken.checked,
      mode: mode.value,
      takeover: takeover.value,
      workerHook: workerHook.checked,
      chunkMB: chunkMB.value,
    })
    token.value = ''
    if (!result.ok) {
      msg.dataset.kind = 'error'
      setText(msg, result.error)
      return
    }
    current = result.config
    save(current)
    clearToken.checked = false
    token.placeholder = current.token ? '已设置（留空保持不变）' : '未设置'
    msg.dataset.kind = 'ok'
    setText(msg, '已保存，刷新页面后生效。')
  })
  root.append(form)
  baseUrl.focus()
}

export function openText(root: ShadowRoot, title: string, text: string, note: string): void {
  closeOthers(root, 'panel')
  const area = h('textarea', { readonly: true, 'aria-label': title })
  area.value = text
  const close = h('button', { type: 'button' }, '关闭')
  const card = h('div', { class: 'card panel', role: 'dialog', 'aria-label': title }, h('h2', {}, title), h('p', { class: 'hint' }, note), area, h('div', { class: 'actions' }, close))
  close.addEventListener('click', () => card.remove())
  root.append(card)
  area.select()
}

export function showInstallNotice(root: ShadowRoot, openSettingsPanel: () => void, dismiss: () => void): void {
  const settings = h('button', { type: 'button' }, '打开设置')
  const ok = h('button', { type: 'button' }, '知道了')
  const card = h(
    'div',
    { class: 'card notice', role: 'dialog', 'aria-label': 'Bili-Archive 已安装' },
    h('h2', {}, 'Bili-Archive 已安装'),
    h('p', {}, USER_SCRIPTS_HINT),
    h('p', { class: 'hint' }, '然后在脚本菜单“设置”里填写 NAS 地址和 Token。'),
    h('div', { class: 'actions' }, settings, ok),
  )
  const close = () => {
    dismiss()
    card.remove()
  }
  settings.addEventListener('click', () => {
    close()
    openSettingsPanel()
  })
  ok.addEventListener('click', close)
  root.append(card)
}

const TOAST_MS = 8000

export function showToast(root: ShadowRoot, text: string, kind: 'ok' | 'error' = 'ok'): void {
  closeOthers(root, 'toast')
  const card = h('div', { class: 'card toast', role: 'status', 'data-testid': 'ba-toast', 'data-kind': kind }, text)
  card.addEventListener('click', () => card.remove())
  root.append(card)
  setTimeout(() => card.remove(), TOAST_MS)
}
