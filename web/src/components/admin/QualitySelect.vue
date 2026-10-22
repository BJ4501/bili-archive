<script setup lang="ts">
import { computed } from 'vue'
import { QUALITY_CAPS, qualityPolicyLabel } from '../../lib/settingsForm'

const props = defineProps<{ modelValue: string; label: string; inheritLabel?: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const options = computed(() => {
  const values = ['best', ...[...QUALITY_CAPS].reverse().map((c) => `max:${c}`)]
  if (props.modelValue && !values.includes(props.modelValue)) values.push(props.modelValue)
  return values.map((value) => ({ value, label: `${qualityPolicyLabel(value)}（${value}）` }))
})
</script>

<template>
  <select
    :value="modelValue"
    :aria-label="label"
    :disabled="disabled"
    @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)"
  >
    <option v-if="inheritLabel !== undefined" value="">{{ inheritLabel }}</option>
    <option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option>
  </select>
</template>
