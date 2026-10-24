<script setup lang="ts">
// F-WEB-2: plays one page (cid) from the server-generated DASH manifest with dash.js.
// Lifecycle: the dash.js player is created lazily by the first load() on mount and reused;
// switching quality within the same codec family while playing swaps the representation in
// place, otherwise the source is re-attached at the current time. Keyboard and fullscreen
// listeners are global, so they are removed and the player destroyed on unmount.
// The parent re-mounts this component (via key) for a different page/version.
import { MediaPlayer, type MediaInfo, type MediaPlayerClass, type QualityChangeRenderedEvent } from 'dashjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { exportUrl, listSubtitles, manifestUrl } from '../../api/player'
import type { PageInfo, Subtitle } from '../../api/types'
import { useDanmakuSettings } from '../../lib/danmaku/useSettings'
import { formatDuration } from '../../lib/format'
import type { PageGroup } from '../../lib/pages'
import { SEEK_STEP, VOLUME_STEP, clampVolume, keyAction, type PlayerAction } from '../../lib/player/keys'
import { defaultQuality, pageVersions, qualityOptions, versionLabel, type QualityOption } from '../../lib/player/tracks'
import DanmakuLayer from './DanmakuLayer.vue'
import DanmakuSettingsPanel from './DanmakuSettingsPanel.vue'

const props = defineProps<{ page: PageInfo; group: PageGroup }>()
const emit = defineEmits<{ version: [cid: string]; loaded: [] }>()

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

const container = ref<HTMLDivElement | null>(null)
const video = ref<HTMLVideoElement | null>(null)
const subtitles = shallowRef<Subtitle[]>([])
const subtitleLang = ref('')
const selectedId = ref<string | null>(null)
const renderedId = ref<string | null>(null)
const paused = ref(true)
const currentTime = ref(0)
const duration = ref(props.page.duration ?? 0)
const volume = ref(1)
const muted = ref(false)
const rate = ref(1)
const fullscreen = ref(false)
const showSettings = ref(false)
const error = ref<string | null>(null)
const danmaku = useDanmakuSettings()
const pipSupported = typeof document !== 'undefined' && document.pictureInPictureEnabled
let player: MediaPlayerClass | null = null

const supports = (mime: string): boolean =>
  typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(mime)

const options = computed(() => qualityOptions(props.page.media_tracks, supports))
const unsupported = computed(() => options.value.filter((o) => !o.supported))
const playable = computed(() => defaultQuality(options.value) !== null)
const versions = computed(() => pageVersions(props.group))
const rendered = computed(() => options.value.find((o) => o.id === renderedId.value) ?? null)
const renderedInfo = computed(() => {
  const option = rendered.value
  if (!option) return ''
  const track = props.page.media_tracks.find((t) => String(t.id) === option.id)
  const size = track?.width && track.height ? ` · ${track.width}×${track.height}` : ''
  return `${option.label}${option.codecs ? ` · ${option.codecs}` : ''}${size}`
})

function selectTrack(tracks: MediaInfo[]): MediaInfo[] {
  const wanted = tracks.find((t) => t.bitrateList.some((b) => b.id === selectedId.value))
  return wanted ? [wanted] : tracks
}

function load(option: QualityOption, startTime: number, autoplay: boolean): void {
  if (!video.value) return
  selectedId.value = option.id
  error.value = null
  if (!player) {
    player = MediaPlayer().create()
    player.updateSettings({
      debug: { logLevel: 2 },
      streaming: { abr: { autoSwitchBitrate: { video: false, audio: false } } },
    })
    player.on(MediaPlayer.events.STREAM_INITIALIZED, () => {
      if (selectedId.value) player?.setRepresentationForTypeById('video', selectedId.value, true)
    })
    player.on(MediaPlayer.events.QUALITY_CHANGE_RENDERED, (e: QualityChangeRenderedEvent) => {
      if (e.mediaType === 'video') renderedId.value = e.newRepresentation.id
    })
    player.on(MediaPlayer.events.ERROR, () => {
      error.value = '播放出错，可尝试切换清晰度或下载 MP4'
    })
    player.setCustomInitialTrackSelectionFunction(selectTrack)
    player.initialize(video.value, manifestUrl(props.page.cid), autoplay, startTime)
    return
  }
  player.setAutoPlay(autoplay)
  player.attachSource(manifestUrl(props.page.cid), startTime)
}

function refreshRendered(): void {
  const representation = player?.getCurrentRepresentationForType('video')
  if (representation) renderedId.value = representation.id
}

function selectQuality(id: string): void {
  const option = options.value.find((o) => o.id === id)
  if (!option?.supported || !video.value) return
  const current = options.value.find((o) => o.id === selectedId.value)
  if (player && current?.family === option.family && !video.value.paused) {
    selectedId.value = id
    player.setRepresentationForTypeById('video', id, true)
  } else {
    load(option, video.value.currentTime, !video.value.paused)
  }
}

function togglePlay(): void {
  const el = video.value
  if (!el) return
  if (el.paused) void el.play().catch(() => {})
  else el.pause()
}

function seekTo(seconds: number): void {
  if (video.value) video.value.currentTime = Math.min(Math.max(0, seconds), duration.value || seconds)
}

function onLoadedMetadata(): void {
  applySubtitle()
  emit('loaded')
}

defineExpose({ seekTo })

function setVolume(value: number): void {
  if (!video.value) return
  video.value.volume = clampVolume(value)
  video.value.muted = false
}

function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen()
  else void container.value?.requestFullscreen().catch(() => {})
}

async function togglePip(): Promise<void> {
  if (!video.value) return
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture()
    else await video.value.requestPictureInPicture()
  } catch {
    error.value = '无法进入画中画'
  }
}

const ACTIONS: Record<PlayerAction, () => void> = {
  'toggle-play': togglePlay,
  'seek-back': () => seekTo(currentTime.value - SEEK_STEP),
  'seek-forward': () => seekTo(currentTime.value + SEEK_STEP),
  'volume-up': () => setVolume(volume.value + VOLUME_STEP),
  'volume-down': () => setVolume(volume.value - VOLUME_STEP),
  fullscreen: toggleFullscreen,
  'toggle-danmaku': () => {
    danmaku.enabled = !danmaku.enabled
  },
}

function onKey(event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  const action = keyAction(event, event.target instanceof HTMLElement ? event.target : null)
  if (!action) return
  event.preventDefault()
  ACTIONS[action]()
}

function syncState(): void {
  const el = video.value
  if (!el) return
  paused.value = el.paused
  currentTime.value = el.currentTime
  if (Number.isFinite(el.duration) && el.duration > 0) duration.value = el.duration
  volume.value = el.volume
  muted.value = el.muted
  rate.value = el.playbackRate
}

function applySubtitle(): void {
  const tracks = video.value?.textTracks
  if (!tracks) return
  for (const track of Array.from(tracks)) {
    track.mode = track.kind === 'subtitles' && track.language === subtitleLang.value ? 'showing' : 'disabled'
  }
}

function onFullscreenChange(): void {
  fullscreen.value = document.fullscreenElement === container.value
}

watch(rate, (value) => {
  if (!video.value) return
  video.value.defaultPlaybackRate = value
  video.value.playbackRate = value
})
watch(subtitleLang, () => nextTick(applySubtitle))

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  const initial = defaultQuality(options.value)
  if (initial) load(initial, 0, false)
  try {
    subtitles.value = await listSubtitles(props.page.cid)
    subtitleLang.value = subtitles.value[0]?.lang ?? ''
  } catch {
    subtitles.value = []
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  player?.destroy()
  player = null
})
</script>

<template>
  <section class="player-wrap" aria-label="播放器">
    <div
      v-if="playable"
      ref="container"
      class="player"
      :class="{ fullscreen }"
      :data-rendered="renderedId ?? ''"
    >
      <video
        ref="video"
        class="player-video"
        playsinline
        preload="auto"
        @click="togglePlay"
        @play="syncState"
        @pause="syncState"
        @timeupdate="syncState"
        @durationchange="syncState"
        @volumechange="syncState"
        @ratechange="syncState"
        @loadedmetadata="onLoadedMetadata"
        @loadeddata="refreshRendered"
        @resize="refreshRendered"
      >
        <track
          v-for="s in subtitles"
          :key="s.lang"
          kind="subtitles"
          :srclang="s.lang"
          :label="s.lang"
          :src="s.url"
          @load="applySubtitle"
        />
      </video>
      <DanmakuLayer :cid="page.cid" :duration="page.duration ?? duration" :video="video" :settings="danmaku" />
      <div class="player-controls">
        <button type="button" :aria-label="paused ? '播放' : '暂停'" @click="togglePlay">
          {{ paused ? '▶' : '❚❚' }}
        </button>
        <span class="player-time">{{ formatDuration(currentTime) }} / {{ formatDuration(duration) }}</span>
        <input
          class="player-seek"
          type="range"
          aria-label="进度"
          min="0"
          :max="duration || 0"
          step="0.1"
          :value="currentTime"
          @input="seekTo(Number(($event.target as HTMLInputElement).value))"
        />
        <button type="button" :aria-label="muted ? '取消静音' : '静音'" @click="video && (video.muted = !video.muted)">
          {{ muted ? '🔇' : '🔊' }}
        </button>
        <input
          class="player-volume"
          type="range"
          aria-label="音量"
          min="0"
          max="1"
          step="0.05"
          :value="muted ? 0 : volume"
          @input="setVolume(Number(($event.target as HTMLInputElement).value))"
        />
        <select v-model.number="rate" aria-label="倍速">
          <option v-for="r in RATES" :key="r" :value="r">{{ r }}×</option>
        </select>
        <select
          aria-label="清晰度"
          :value="selectedId ?? ''"
          @change="selectQuality(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="o in options" :key="o.id" :value="o.id" :disabled="!o.supported">
            {{ o.label }}{{ o.supported ? '' : '（不支持）' }}
          </option>
        </select>
        <select
          v-if="versions.length > 1"
          aria-label="版本"
          :value="page.cid"
          @change="emit('version', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="v in versions" :key="v.cid" :value="v.cid">{{ versionLabel(v, group) }}</option>
        </select>
        <select v-if="subtitles.length" v-model="subtitleLang" aria-label="字幕">
          <option value="">字幕关闭</option>
          <option v-for="s in subtitles" :key="s.lang" :value="s.lang">{{ s.lang }}</option>
        </select>
        <button type="button" :aria-pressed="danmaku.enabled" @click="danmaku.enabled = !danmaku.enabled">弹幕</button>
        <button type="button" :aria-expanded="showSettings" @click="showSettings = !showSettings">弹幕设置</button>
        <button v-if="pipSupported" type="button" @click="togglePip">画中画</button>
        <button type="button" @click="toggleFullscreen">{{ fullscreen ? '退出全屏' : '全屏' }}</button>
      </div>
      <DanmakuSettingsPanel v-if="showSettings" />
    </div>
    <p v-else class="notice error" role="alert">
      <template v-if="options.length">
        浏览器不支持该分 P 的视频编码（{{ options.map((o) => o.codecs).join('、') }}），可
        <a :href="exportUrl(page.cid)" download>下载 MP4</a>
      </template>
      <template v-else>该分 P 尚未下载</template>
    </p>
    <p v-if="playable" class="player-info muted">
      <span>当前编码：{{ renderedInfo || '加载中…' }}</span>
      <template v-for="o in unsupported" :key="o.id">
        · {{ o.label }} 浏览器不支持，<a :href="exportUrl(page.cid, o.qn)" download>下载 MP4</a>
      </template>
    </p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
  </section>
</template>
