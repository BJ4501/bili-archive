<script setup lang="ts">
import { ref, watch } from 'vue'
import { getSettings, putSettings, type SettingsState } from '../../api/admin'
import ActionResult from '../../components/ActionResult.vue'
import QualitySelect from '../../components/admin/QualitySelect.vue'
import StatusMessage from '../../components/StatusMessage.vue'
import { useAction } from '../../lib/action'
import { useResource } from '../../lib/resource'
import {
  SETTING_FIELDS,
  SETTING_GROUPS,
  diffSettings,
  toForm,
  toFormValue,
  type SettingField,
  type SettingsForm,
} from '../../lib/settingsForm'

const DANMAKU_TIERS = '<7 天每天；7–30 天每 3 天；30–365 天每 14 天；>365 天每 60 天'
const COMMENT_TIERS = '<7 天每天；7–30 天每周；30–365 天每月；>365 天每季度'

const { data, error, loading } = useResource((signal) => getSettings(signal))
const form = ref<SettingsForm>({})
const errors = ref<Record<string, string>>({})
const action = useAction()

function apply(state: SettingsState): void {
  data.value = state
  form.value = toForm(state.effective)
  errors.value = {}
}

watch(data, (state) => {
  if (state && !Object.keys(form.value).length) form.value = toForm(state.effective)
})

const fieldsOf = (group: string): SettingField[] => SETTING_FIELDS.filter((f) => f.group === group)
const overridden = (key: string): boolean => !!data.value && key in data.value.overrides
const envText = (field: SettingField): string => {
  const value = toFormValue(field, data.value?.env[field.key])
  if (typeof value === 'boolean') return value ? '开' : '关'
  return value === '' ? '（空）' : value
}

const save = () =>
  action.run(async () => {
    if (!data.value) return
    const diff = diffSettings(form.value, data.value.effective)
    errors.value = diff.errors
    if (Object.keys(diff.errors).length) throw new Error('请修正标红的设置项')
    if (!Object.keys(diff.changes).length) return '没有需要保存的修改'
    apply(await putSettings(diff.changes))
    return `已保存 ${Object.keys(diff.changes).length} 项设置`
  })

const reset = (field: SettingField) =>
  action.run(async () => {
    apply(await putSettings({ [field.key]: null }))
    return `「${field.label}」已恢复为环境变量值`
  })
</script>

<template>
  <section class="admin-page">
    <h1>设置</h1>
    <StatusMessage :loading="loading && !data" :error="error" />
    <form v-if="data" class="settings-form" novalidate @submit.prevent="save">
      <fieldset v-for="group in SETTING_GROUPS" :key="group" class="panel">
        <legend>{{ group }}</legend>
        <div v-for="field in fieldsOf(group)" :key="field.key" class="setting-row">
          <label v-if="field.kind === 'bool'" class="check">
            <input v-model="form[field.key]" type="checkbox" :name="field.key" />
            {{ field.label }}
          </label>
          <label v-else class="field">
            <span>{{ field.label }}</span>
            <QualitySelect
              v-if="field.kind === 'quality'"
              :model-value="String(form[field.key])"
              :label="field.label"
              @update:model-value="form[field.key] = $event"
            />
            <input
              v-else
              v-model="form[field.key]"
              :name="field.key"
              :aria-invalid="!!errors[field.key]"
              :aria-describedby="`${field.key}-hint`"
              autocomplete="off"
            />
          </label>
          <p :id="`${field.key}-hint`" class="muted small">
            <span v-if="field.hint">{{ field.hint }}；</span>环境变量值：{{ envText(field) }}
            <template v-if="overridden(field.key)">
              <span class="badge">已覆盖</span>
              <button type="button" class="link-button" :disabled="action.busy.value" @click="reset(field)">
                恢复默认
              </button>
            </template>
          </p>
          <p v-if="errors[field.key]" class="notice error">{{ errors[field.key] }}</p>
        </div>
        <template v-if="group === '刷新策略'">
          <p class="muted small">弹幕刷新（F-DM-4）：{{ DANMAKU_TIERS }}；失效视频停止刷新。</p>
          <p class="muted small">评论刷新（F-CM-4）：{{ COMMENT_TIERS }}。</p>
        </template>
      </fieldset>
      <div class="form-actions">
        <button type="submit" class="primary" :disabled="action.busy.value">保存设置</button>
        <ActionResult :message="action.message.value" :failure="action.failure.value" />
      </div>
    </form>
  </section>
</template>
