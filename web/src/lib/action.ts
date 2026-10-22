import { ref, type Ref } from 'vue'
import { describeError } from './resource'

export interface Action {
  busy: Ref<boolean>
  message: Ref<string | null>
  failure: Ref<string | null>
  run: (task: () => Promise<string | void>) => Promise<boolean>
}

export function useAction(): Action {
  const busy = ref(false)
  const message = ref<string | null>(null)
  const failure = ref<string | null>(null)

  async function run(task: () => Promise<string | void>): Promise<boolean> {
    busy.value = true
    message.value = failure.value = null
    try {
      message.value = (await task()) ?? null
      return true
    } catch (e) {
      failure.value = describeError(e)
      return false
    } finally {
      busy.value = false
    }
  }

  return { busy, message, failure, run }
}
