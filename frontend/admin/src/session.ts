import { computed, ref, shallowRef } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, loggedIn, logout } from './api'
import { router } from './router'

// Serialize actions on the same route without dropping a new screen's initial load.
const running = shallowRef<typeof router.currentRoute.value>()
export const busy = computed(() => running.value === router.currentRoute.value)
// Applications waiting for review, shown as a badge on 司机审核 in the sidebar.
export const pending = ref(0)
let badgeRevision = 0
export async function refreshPending() {
  if (!loggedIn() || !can('pendingCount')) return
  try {
    const revision = ++badgeRevision
    const result = await api<{ pending: number }>('pendingCount')
    if (revision === badgeRevision && loggedIn()) pending.value = result.pending
  } catch {
    if (!loggedIn()) signOut()
  }
}
export function signOut() {
  badgeRevision++
  pending.value = 0
  logout()
  void router.replace('/login')
}
export async function run(task: () => Promise<void>) {
  if (busy.value) return
  const route = router.currentRoute.value
  running.value = route
  try {
    await task()
  } catch (e) {
    if (!loggedIn()) signOut()
    if (router.currentRoute.value !== route) return
    const msg =
      e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : '无法连接管理服务，请检查网络和配置'
    void MessagePlugin.error(msg)
  } finally {
    if (running.value === route) running.value = undefined
  }
}
