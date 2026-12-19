// Shared request state for every view: one busy flag, one error path, one sign-out.
import { ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { loggedIn, logout } from './api'
import { router } from './router'

export const busy = ref(false)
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
