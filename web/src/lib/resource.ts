import { ref, shallowRef, watch, type Ref, type ShallowRef, type WatchSource } from 'vue'
import { ApiError } from '../api/client'

export interface Resource<T> {
  data: ShallowRef<T | null>
  error: Ref<string | null>
  loading: Ref<boolean>
  reload: () => Promise<void>
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.status === 404 ? '未找到' : error.message
  return error instanceof Error ? error.message : String(error)
}

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  source?: WatchSource<unknown>,
): Resource<T> {
  const data = shallowRef<T | null>(null)
  const error = ref<string | null>(null)
  const loading = ref(false)
  let controller: AbortController | null = null

  async function reload(): Promise<void> {
    controller?.abort()
    const current = (controller = new AbortController())
    loading.value = true
    error.value = null
    try {
      const value = await load(current.signal)
      if (controller === current) data.value = value
    } catch (e) {
      if (controller !== current || current.signal.aborted) return
      if (e instanceof ApiError && e.status === 401) return
      error.value = describeError(e)
    } finally {
      if (controller === current) loading.value = false
    }
  }

  if (source) watch(source, reload, { immediate: true })
  else void reload()
  return { data, error, loading, reload }
}
