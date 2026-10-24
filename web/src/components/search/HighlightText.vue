<script setup lang="ts">
import { computed } from 'vue'
import type { Highlight } from '../../api/types'
import { highlightSegments } from '../../lib/search'

const props = defineProps<{ content: string; highlights: Highlight[] }>()

const segments = computed(() => highlightSegments(props.content, props.highlights))
</script>

<template>
  <span class="highlight-text">
    <template v-for="(s, i) in segments" :key="i">
      <mark v-if="s.hit">{{ s.text }}</mark>
      <template v-else>{{ s.text }}</template>
    </template>
  </span>
</template>
