<script setup lang="ts">
import { archiveLabel, remoteLabel } from '../lib/labels'

defineProps<{ remote: string; archive: string }>()
</script>

<template>
  <span class="badges">
    <span class="badge" :class="remote === 'normal' ? 'ok' : 'danger'" :data-remote="remote">{{ remoteLabel(remote) }}</span>
    <span class="badge" :class="archive === 'complete' ? 'ok' : 'warn'" :data-archive="archive">
      {{ archiveLabel(archive) }}
    </span>
  </span>
</template>
