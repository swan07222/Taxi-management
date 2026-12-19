// Shared request state for every view: one busy flag, one error path, one sign-out.
import { ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, loggedIn, logout } from './api'
import { router } from './router'

export const busy = ref(false)
// Applications waiting for review, shown as a badge on 司机审核 in the sidebar.
export const pending = ref(0)
export async function refreshPending() {
  if (!loggedIn()) return
  try {
    pending.value = (await api<{ pending: number }>('dashboard')).pending
  } catch {
    // The badge is a hint; a failed refresh must not interrupt the page.
  }
}
export function signOut() {
  logout()
  void router.replace('/login')
}
export async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await task()
  } catch (e) {
    if (!loggedIn()) signOut()
    const msg =
      e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : '无法连接管理服务，请检查网络和配置'
    void MessagePlugin.error(msg)
  } finally {
    busy.value = false
  }
}
