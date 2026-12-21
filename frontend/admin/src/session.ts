import { computed, ref, shallowRef } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, loggedIn, logout, revoke } from './api'
import { router } from './router'

// Serialize actions on the same route without dropping a new screen's initial load.
const running = shallowRef<typeof router.currentRoute.value>()
export const busy = computed(() => running.value === router.currentRoute.value)
// Applications waiting for review (badge on 司机审核), open alerts and open SOS calls (异常提醒).
// The service returns 0 for counts the role cannot see.
export const pending = ref(0)
export const alerts = ref(0)
export const sos = ref(0)
let badgeRevision = 0
export async function refreshPending() {
  if (!loggedIn() || !can('pendingCount')) return
  try {
    const revision = ++badgeRevision
    const result = await api<{ pending: number; alerts?: number; sos?: number }>('pendingCount')
    if (revision !== badgeRevision || !loggedIn()) return
    pending.value = result.pending || 0
    alerts.value = result.alerts || 0
    const next = result.sos || 0
    if (next > sos.value) raiseSos()
    sos.value = next
    if (!next) stopFlash()
  } catch {
    if (!loggedIn()) signOut()
  }
}
// A new SOS call: a short two-tone beep and a flashing tab title until someone looks at 异常提醒.
let audio: AudioContext | undefined
function beep() {
  try {
    audio ??= new AudioContext()
    void audio.resume()
    const start = audio.currentTime
    for (const [offset, pitch] of [
      [0, 880],
      [0.25, 660],
      [0.5, 880],
    ]) {
      const tone = audio.createOscillator()
      const gain = audio.createGain()
      tone.frequency.value = pitch
      gain.gain.setValueAtTime(0.25, start + offset)
      gain.gain.exponentialRampToValueAtTime(0.001, start + offset + 0.2)
      tone.connect(gain).connect(audio.destination)
      tone.start(start + offset)
      tone.stop(start + offset + 0.2)
    }
  } catch {
    // No audio device or autoplay blocked: the banner and title still show.
  }
}
let flashTimer = 0
let title = ''
function raiseSos() {
  beep()
  if (flashTimer) return
  title = document.title
  flashTimer = window.setInterval(() => {
    document.title = document.title === title ? '【紧急求助】' + title : title
  }, 1000)
}
export function stopFlash() {
  if (!flashTimer) return
  window.clearInterval(flashTimer)
  flashTimer = 0
  document.title = title
}
export function signOut() {
  badgeRevision++
  pending.value = 0
  alerts.value = 0
  sos.value = 0
  stopFlash()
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
