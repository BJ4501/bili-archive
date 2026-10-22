<script setup lang="ts">
import { ref } from 'vue'
import { createToken, listTokens, revokeToken, type ApiToken, type CreatedToken } from '../../api/admin'
import ActionResult from '../../components/ActionResult.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { useAction } from '../../lib/action'
import { TOKEN_SCOPES } from '../../lib/admin'
import { formatDateTime } from '../../lib/format'
import { useResource } from '../../lib/resource'

const { data, error, loading, reload } = useResource((signal) => listTokens(signal))

const name = ref('')
const scopes = ref<string[]>(['us:read'])
const created = ref<CreatedToken | null>(null)
const createAction = useAction()
const listAction = useAction()

const create = () =>
  createAction.run(async () => {
    created.value = null
    if (!name.value.trim()) throw new Error('请填写名称')
    if (!scopes.value.length) throw new Error('至少选择一个权限')
    created.value = await createToken(name.value.trim(), scopes.value)
    name.value = ''
    await reload()
  })

const revoke = (token: ApiToken) => {
  if (!window.confirm(`撤销 Token「${token.name}」？使用它的脚本和签名链接将立即失效。`)) return
  return listAction.run(async () => {
    await revokeToken(token.id)
    if (created.value?.id === token.id) created.value = null
    await reload()
    return `已撤销「${token.name}」`
  })
}
</script>

<template>
  <section class="admin-page">
    <h1>脚本 Token</h1>

    <form class="panel form-grid" aria-label="创建 Token" @submit.prevent="create">
      <h2>创建 Token</h2>
      <label class="field">
        <span>名称</span>
        <input v-model="name" name="name" maxlength="128" placeholder="如：台式机油猴" />
      </label>
      <fieldset class="plain-fieldset">
        <legend>权限</legend>
        <label v-for="s in TOKEN_SCOPES" :key="s.value" class="check">
          <input v-model="scopes" type="checkbox" :value="s.value" />
          {{ s.value }} — {{ s.label }}
        </label>
      </fieldset>
      <div>
        <button type="submit" class="primary" :disabled="createAction.busy.value">创建</button>
      </div>
      <ActionResult :failure="createAction.failure.value" />
      <div v-if="created" class="token-once" role="status">
        <p>Token「{{ created.name }}」已创建，明文只显示这一次，请立即复制：</p>
        <input :value="created.token" readonly aria-label="新 Token" @focus="($event.target as HTMLInputElement).select()" />
      </div>
    </form>

    <StatusMessage :loading="loading && !data" :error="error" />
    <ActionResult :message="listAction.message.value" :failure="listAction.failure.value" />
    <table v-if="data?.items.length" class="data-table" aria-label="Token 列表">
      <thead>
        <tr>
          <th>名称</th>
          <th>权限</th>
          <th>创建时间</th>
          <th>状态</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="t in data.items" :key="t.id" :data-token-id="t.id">
          <th scope="row" class="cell-title">{{ t.name }}</th>
          <td>{{ t.scopes.join(', ') }}</td>
          <td class="nowrap">{{ formatDateTime(t.created_at) }}</td>
          <td class="nowrap">{{ t.active ? '有效' : `已撤销（${formatDateTime(t.revoked_at)}）` }}</td>
          <td>
            <button
              v-if="t.active"
              type="button"
              class="danger"
              :disabled="listAction.busy.value"
              @click="revoke(t)"
            >
              撤销
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-else-if="data" class="muted">还没有 Token。</p>
  </section>
</template>
