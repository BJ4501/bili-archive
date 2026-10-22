<script setup lang="ts">
import { computed } from 'vue'
import { DISPLAY_AREAS, type DisplayArea } from '../../lib/danmaku/settings'
import { useDanmakuSettings } from '../../lib/danmaku/useSettings'

const settings = useDanmakuSettings()
const AREA_LABELS: Record<DisplayArea, string> = { 0.25: '1/4 屏', 0.5: '半屏', 1: '全屏' }

const percent = (key: 'opacity' | 'density' | 'fontScale') =>
  computed({
    get: () => Math.round(settings[key] * 100),
    set: (value: number) => {
      settings[key] = value / 100
    },
  })

const opacity = percent('opacity')
const density = percent('density')
const fontScale = percent('fontScale')

const blocked = computed({
  get: () => settings.blocked.join('\n'),
  set: (text: string) => {
    settings.blocked = text.split('\n').map((line) => line.trim()).filter(Boolean)
  },
})
</script>

<template>
  <form class="danmaku-settings" aria-label="弹幕设置" @submit.prevent>
    <label class="check"><input v-model="settings.enabled" type="checkbox" />显示弹幕</label>
    <label class="field">
      <span>不透明度 {{ opacity }}%</span>
      <input v-model.number="opacity" type="range" min="10" max="100" step="5" />
    </label>
    <label class="field">
      <span>显示区域</span>
      <select v-model.number="settings.area">
        <option v-for="a in DISPLAY_AREAS" :key="a" :value="a">{{ AREA_LABELS[a] }}</option>
      </select>
    </label>
    <label class="field">
      <span>密度 {{ density }}%</span>
      <input v-model.number="density" type="range" min="0" max="100" step="10" />
    </label>
    <label class="field">
      <span>字号 {{ fontScale }}%</span>
      <input v-model.number="fontScale" type="range" min="50" max="200" step="10" />
    </label>
    <fieldset class="kinds">
      <legend>类型</legend>
      <label class="check"><input v-model="settings.showScroll" type="checkbox" />滚动</label>
      <label class="check"><input v-model="settings.showTop" type="checkbox" />顶部</label>
      <label class="check"><input v-model="settings.showBottom" type="checkbox" />底部</label>
    </fieldset>
    <label class="field">
      <span>屏蔽词（每行一个，/正则/ 形式为正则）</span>
      <textarea v-model.lazy="blocked" rows="3" spellcheck="false" />
    </label>
  </form>
</template>
