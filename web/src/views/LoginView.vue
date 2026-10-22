<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { login } from '../api/auth'
import { describeError } from '../lib/resource'
import { safeNext } from '../lib/next'

const route = useRoute()
const router = useRouter()
const password = ref('')
const error = ref<string | null>(null)
const busy = ref(false)

async function submit(): Promise<void> {
  if (!password.value || busy.value) return
  busy.value = true
  error.value = null
  try {
    if (await login(password.value)) {
      await router.replace(safeNext(route.query.next))
    } else {
      error.value = '密码错误'
    }
  } catch (e) {
    error.value = describeError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="login card" @submit.prevent="submit">
    <h1>Bili-Archive</h1>
    <label>
      管理员密码
      <input v-model="password" type="password" name="password" autocomplete="current-password" autofocus required />
    </label>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <button type="submit" class="primary" :disabled="busy || !password">登录</button>
  </form>
</template>
