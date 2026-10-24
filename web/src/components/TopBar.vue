<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { logout } from '../api/auth'
import { LOGIN_PATH } from '../lib/next'

const router = useRouter()
const busy = ref(false)

async function onLogout(): Promise<void> {
  busy.value = true
  try {
    await logout()
  } catch {
    // the session cookie is dropped server-side; go to login regardless
  } finally {
    busy.value = false
    await router.push(LOGIN_PATH)
  }
}
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">Bili-Archive</RouterLink>
    <nav class="topnav">
      <RouterLink to="/" exact-active-class="active">库</RouterLink>
      <RouterLink to="/search" active-class="active">搜索</RouterLink>
      <RouterLink to="/admin" active-class="active">管理</RouterLink>
    </nav>
    <button type="button" class="link-button" :disabled="busy" @click="onLogout">退出</button>
  </header>
</template>
