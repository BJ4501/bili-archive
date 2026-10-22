<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  createQrcode,
  getBiliStatus,
  importCookie,
  pollQrcode,
  setAccountMode,
  type AccountMode,
  type QrState,
  type QrTicket,
} from '../../api/admin'
import ActionResult from '../../components/ActionResult.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { useAction } from '../../lib/action'
import { CIRCUIT_LABELS } from '../../lib/admin'
import { useResource } from '../../lib/resource'

const QR_POLL_MS = 2000
const STATUS_LABELS: Record<string, string> = { logged_out: '未登录', active: '已登录', expired: '已过期' }
const QR_LABELS: Record<QrState, string> = {
  waiting: '等待扫码',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已过期',
  success: '登录成功',
}

const { data: status, error, loading, reload } = useResource((signal) => getBiliStatus(signal))

const mode = ref<AccountMode>('main')
const targetMid = ref('')
const modeAction = useAction()
watch(status, (s) => {
  if (!s) return
  mode.value = s.mode
  targetMid.value = s.target_mid && s.mode === 'alt' ? String(s.target_mid) : ''
})

const targetError = computed(() =>
  mode.value === 'alt' && !/^[1-9]\d*$/.test(targetMid.value.trim()) ? '请填写目标账号 mid（正整数）' : null,
)

const saveMode = () =>
  modeAction.run(async () => {
    if (targetError.value) throw new Error(targetError.value)
    status.value = await setAccountMode(mode.value, mode.value === 'alt' ? Number(targetMid.value.trim()) : null)
    return mode.value === 'alt' ? '已切换到小号模式' : '已切换到主号模式'
  })

const qr = ref<QrTicket | null>(null)
const qrState = ref<QrState | null>(null)
const qrMessage = ref<string | null>(null)
const qrAction = useAction()
let qrTimer: ReturnType<typeof setTimeout> | null = null
const qrImage = computed(() => (qr.value ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.value.svg)}` : ''))

function stopPolling(): void {
  if (qrTimer) clearTimeout(qrTimer)
  qrTimer = null
}

function schedulePoll(key: string): void {
  stopPolling()
  qrTimer = setTimeout(() => void poll(key), QR_POLL_MS)
}

async function poll(key: string): Promise<void> {
  if (qr.value?.key !== key) return
  const ok = await qrAction.run(async () => {
    const result = await pollQrcode(key)
    if (qr.value?.key !== key) return
    qrState.value = result.state
    qrMessage.value = result.message
  })
  if (qr.value?.key !== key) return
  if (!ok || qrState.value === 'expired') return
  if (qrState.value === 'success') {
    qr.value = null
    await reload()
    return
  }
  schedulePoll(key)
}

const startQr = () =>
  qrAction.run(async () => {
    stopPolling()
    qr.value = await createQrcode()
    qrState.value = 'waiting'
    qrMessage.value = null
    schedulePoll(qr.value.key)
  })

onBeforeUnmount(stopPolling)

const cookie = ref('')
const refreshToken = ref('')
const cookieWarnings = ref<string[]>([])
const cookieAction = useAction()

const submitCookie = () =>
  cookieAction.run(async () => {
    if (!cookie.value.trim()) throw new Error('请粘贴 Cookie')
    const result = await importCookie(cookie.value.trim(), refreshToken.value.trim() || null)
    status.value = result.status
    cookieWarnings.value = result.warnings
    cookie.value = refreshToken.value = ''
    return result.status.logged_in ? 'Cookie 已导入' : 'Cookie 已保存，但校验未通过'
  })
</script>

<template>
  <section class="admin-page">
    <h1>账号</h1>
    <StatusMessage :loading="loading && !status" :error="error" />

    <div v-if="status" class="panel" aria-label="登录状态">
      <h2>登录状态</h2>
      <ul v-if="status.notices.length" class="plain-list">
        <li v-for="n in status.notices" :key="n" class="notice warn-text">{{ n }}</li>
      </ul>
      <dl class="kv">
        <dt>模式</dt>
        <dd data-testid="account-mode">{{ status.mode === 'alt' ? '小号模式' : '主号模式' }}</dd>
        <dt>状态</dt>
        <dd data-testid="account-status">{{ STATUS_LABELS[status.status] ?? status.status }}</dd>
        <dt>用户</dt>
        <dd>{{ status.uname ?? '—' }}{{ status.mid ? `（mid ${status.mid}）` : '' }}</dd>
        <template v-if="status.mode === 'alt'">
          <dt>目标账号</dt>
          <dd>{{ status.target_mid ?? '未设置' }}</dd>
        </template>
        <dt>Cookie 自动刷新</dt>
        <dd>{{ status.auto_refresh ? '开启' : '关闭' }}</dd>
        <dt>设备指纹</dt>
        <dd>{{ status.fingerprint.activated ? '已激活' : '未激活' }}</dd>
        <dt>熔断</dt>
        <dd>{{ CIRCUIT_LABELS[status.circuit.state] ?? status.circuit.state }}</dd>
        <template v-if="status.last_check_error">
          <dt>上次校验</dt>
          <dd class="text-danger">{{ status.last_check_error }}</dd>
        </template>
      </dl>
    </div>

    <form v-if="status" class="panel form-grid" aria-label="账号模式" @submit.prevent="saveMode">
      <h2>账号模式</h2>
      <label class="check">
        <input v-model="mode" type="radio" name="mode" value="main" />
        主号模式（登录本人账号，可访问私密收藏夹）
      </label>
      <label class="check">
        <input v-model="mode" type="radio" name="mode" value="alt" />
        小号模式（只拉取目标账号的公开收藏夹）
      </label>
      <label v-if="mode === 'alt'" class="field">
        <span>目标账号 mid</span>
        <input v-model="targetMid" inputmode="numeric" name="target_mid" :aria-invalid="!!targetError" />
      </label>
      <p v-if="mode === 'alt' && targetError" class="notice error">{{ targetError }}</p>
      <div>
        <button type="submit" class="primary" :disabled="modeAction.busy.value">保存模式</button>
      </div>
      <ActionResult :message="modeAction.message.value" :failure="modeAction.failure.value" />
    </form>

    <div class="admin-grid">
      <div class="panel" aria-label="扫码登录">
        <h2>扫码登录</h2>
        <button type="button" :disabled="qrAction.busy.value && !qr" @click="startQr">
          {{ qr ? '重新生成二维码' : '生成二维码' }}
        </button>
        <div v-if="qr" class="qr">
          <img :src="qrImage" alt="登录二维码" width="200" height="200" />
        </div>
        <p v-if="qrState" class="notice" role="status" data-testid="qr-state">
          {{ QR_LABELS[qrState] }}{{ qrMessage ? `：${qrMessage}` : '' }}
        </p>
        <p v-if="qrAction.failure.value" class="notice error" role="alert">{{ qrAction.failure.value }}</p>
      </div>

      <form class="panel form-grid" aria-label="导入 Cookie" @submit.prevent="submitCookie">
        <h2>导入 Cookie</h2>
        <label class="field">
          <span>Cookie 或 cookies.txt 内容</span>
          <textarea v-model="cookie" name="cookie" rows="4" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field">
          <span>refresh_token（可选）</span>
          <input v-model="refreshToken" name="refresh_token" autocomplete="off" />
        </label>
        <div>
          <button type="submit" class="primary" :disabled="cookieAction.busy.value">导入</button>
        </div>
        <ActionResult :message="cookieAction.message.value" :failure="cookieAction.failure.value" />
        <ul v-if="cookieWarnings.length" class="plain-list">
          <li v-for="w in cookieWarnings" :key="w" class="notice warn-text">{{ w }}</li>
        </ul>
      </form>
    </div>
  </section>
</template>
