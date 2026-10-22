<script setup lang="ts">
defineProps<{ loading?: boolean; error?: string | null }>()
</script>

<template>
  <p v-if="error" class="notice error" role="alert">{{ error }}</p>
  <p v-else-if="loading" class="notice">加载中…</p>
</template>
