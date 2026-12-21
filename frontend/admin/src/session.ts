import { computed, ref, shallowRef } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, loggedIn, logout, revoke } from './api'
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
  revoke()
  logout()
  void router.replace('/login')
}
// A list reload asked for while another task runs waits for it instead of being dropped;
// only the latest such request is kept. Other actions are dropped so a double click acts once.
let queued: { task: () => Promise<void>; route: typeof router.currentRoute.value } | undefined
export async function run(task: () => Promise<void>, { queue = false } = {}) {
  if (busy.value) {
    if (queue) queued = { task, route: router.currentRoute.value }
    return
  }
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
    if (queued?.route === route) {
      const { task: next } = queued
      queued = undefined
      if (router.currentRoute.value === route) void run(next)
    }
  }
}
