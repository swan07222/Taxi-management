import { computed, ref, shallowRef } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, loggedIn, logout, mustChangePassword, revoke } from './api'
import { router } from './router'

// Serialize actions on the same route without dropping a new screen's initial load.
const running = shallowRef<typeof router.currentRoute.value>()
export const busy = computed(() => running.value === router.currentRoute.value)
// Applications waiting for review (badge on 司机审核), open alerts and open SOS calls (异常提醒).
// The service returns 0 for counts the role cannot see.
type Counts = { pending: number; alerts: number; sos: number; unacknowledged?: string[] }
export const counts = ref<Counts>()
export const countFailed = ref(false)
export const sos = computed(() => counts.value?.sos ?? 0)
let badgeRevision = 0
export async function refreshPending() {
  if (!loggedIn() || mustChangePassword.value || !(can('alerts') || can('applications'))) return
  const revision = ++badgeRevision
  try {
    const result = await api<Counts>('pendingCount', { includeIds: true })
    if (revision !== badgeRevision || !loggedIn()) return
    if (![result.pending, result.alerts, result.sos].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw Error('待处理数量无效')
    const ids = result.unacknowledged,
      previous = counts.value?.unacknowledged || []
    if (ids ? ids.some((id) => !previous.includes(id)) : result.sos > sos.value) raiseSos()
    if (ids && (ids.length !== previous.length || ids.some((id) => !previous.includes(id)))) wake.value++
    counts.value = result
    countFailed.value = false
    if (!result.sos || ids?.length === 0) stopFlash()
  } catch {
    if (revision !== badgeRevision) return
    if (!loggedIn()) return signOut()
    countFailed.value = true
  }
}
// A new SOS call: a short two-tone beep and a flashing tab title until all new calls are claimed.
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
export const wake = ref(0)
export const connected = ref(false)
export function subscribeSos() {
  const url = import.meta.env.VITE_ADMIN_REALTIME_URL
  if (!url || !/^wss:\/\//.test(url) || !loggedIn() || !can('alerts') || mustChangePassword.value) return
  let closed = false,
    socket: WebSocket | undefined,
    retry = 0
  function reconnect() {
    connected.value = false
    if (!closed) retry = window.setTimeout(connect, 5000)
  }
  async function connect() {
    try {
      const { ticket } = await api<{ ticket: string }>('sosTicket')
      if (closed || !ticket) return
      socket = new WebSocket(url, ['jdl-admin', ticket])
      socket.onopen = () => {
        if (!closed) {
          connected.value = true
          void refreshPending()
        }
      }
      socket.onmessage = (event) => {
        if (!closed && event.data === 'change') {
          wake.value++
          void refreshPending()
        }
      }
      socket.onclose = () => {
        if (!closed) reconnect()
      }
    } catch {
      if (!closed) reconnect()
    }
  }
  void connect()
  return () => {
    closed = true
    window.clearTimeout(retry)
    socket?.close()
    connected.value = false
  }
}
// Only in memory. Never put a caller's number in the URL or web storage.
export const savedOrderFilters = ref<Record<string, string>>()
export const exportsMade = ref<string[]>([])
let lookup: { section: string; term: string } | undefined
export function quickFind(section: string, term: string) {
  lookup = { section, term }
  void router.push({ path: '/' + section, query: { lookup: String(Date.now()) } })
}
export function takeLookup(section: string) {
  if (lookup?.section !== section) return ''
  const term = lookup.term
  lookup = undefined
  return term
}
export function signOut() {
  savedOrderFilters.value = undefined
  exportsMade.value = []
  lookup = undefined
  badgeRevision++
  counts.value = undefined
  countFailed.value = false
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
