<script setup lang="ts">
import { api } from '../../api/client'
import type { Stats } from '../../api/types'
import StatusMessage from '../../components/StatusMessage.vue'
import { formatBytes } from '../../lib/format'
import { useResource } from '../../lib/resource'

const { data, error, loading } = useResource((signal) => api.get<Stats>('/api/stats', {}, signal))
</script>

<template>
  <section>
    <h1>概览</h1>
    <StatusMessage :loading="loading" :error="error" />
    <dl v-if="data" class="kv">
      <dt>媒体占用</dt>
      <dd>{{ formatBytes(data.storage.media_bytes) }}</dd>
      <template v-for="(value, key) in data.library" :key="key">
        <dt>{{ key }}</dt>
        <dd>{{ value }}</dd>
      </template>
    </dl>
  </section>
</template>
