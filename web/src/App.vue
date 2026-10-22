<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import TopBar from './components/TopBar.vue'

const route = useRoute()
const showBar = computed(() => !route.meta.public)
</script>

<template>
  <TopBar v-if="showBar" />
  <main class="page">
    <RouterView />
  </main>
</template>
