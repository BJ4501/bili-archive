<script setup lang="ts">
import { computed } from 'vue'

export interface Option {
  value: string
  label: string
}

const props = defineProps<{ label: string; modelValue: string; options: Option[] }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const choices = computed<Option[]>(() =>
  props.options.some((o) => o.value === props.modelValue)
    ? props.options
    : [...props.options, { value: props.modelValue, label: props.modelValue }],
)
</script>

<template>
  <label class="field">
    <span>{{ label }}</span>
    <select :value="modelValue" @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)">
      <option v-for="option in choices" :key="option.value" :value="option.value">{{ option.label }}</option>
    </select>
  </label>
</template>
