import { ref } from 'vue'
import { loggedIn } from './api'
export type ReadState = 'loading' | 'ready' | 'failed' | 'forbidden'
// Call load inside run() so an expired session still follows the shared sign-out path.
export function useRead(read: () => Promise<void>) {
  const state = ref<ReadState>('loading')
  async function load() {
    state.value = 'loading'
    try {
      await read()
      state.value = 'ready'
    } catch (error) {
      state.value = (error as { status?: number })?.status === 403 ? 'forbidden' : 'failed'
      if (!loggedIn()) throw error
    }
  }
  return { state, load }
}
