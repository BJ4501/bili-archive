<script setup lang="ts">
defineProps<{ message?: string | null; failure?: string | null }>()
</script>

<template>
  <p v-if="failure" class="notice error" role="alert">{{ failure }}</p>
  <p v-else-if="message" class="notice" role="status">{{ message }}</p>
</template>
