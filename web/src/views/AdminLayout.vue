<script setup lang="ts">
import { ADMIN_SECTIONS } from '../router'
</script>

<template>
  <div class="admin">
    <nav class="admin-nav">
      <RouterLink :to="{ name: 'admin' }" exact-active-class="active">概览</RouterLink>
      <RouterLink
        v-for="section in ADMIN_SECTIONS"
        :key="section.path"
        :to="{ name: `admin-${section.path}` }"
        active-class="active"
      >
        {{ section.title }}
      </RouterLink>
    </nav>
    <div class="admin-body">
      <RouterView />
    </div>
  </div>
</template>
