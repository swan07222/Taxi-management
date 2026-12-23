import { computed, ref, shallowRef, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, loggedIn, logout, mustChangePassword, onSessionEnd, renew, revoke } from './api'
import { router } from '../router'
import { sosChanges, type Counts } from './pending'

// Serialize actions on the same route without dropping a new screen's initial load.
const running = shallowRef<typeof router.currentRoute.value>()
export const busy = computed(() => running.value === router.currentRoute.value)
// Applications waiting for review (badge on 司机审核), open alerts and open SOS calls (异常提醒).
export const counts = ref<Counts>()
export const countFailed = ref(false)
export const sos = computed(() => counts.value?.sos ?? 0)
let badgeRevision = 0
export async function refreshPending() {
  if (
    !loggedIn() ||
    mustChangePassword.value ||
    !(can('alerts') || can('applications') || can('announcements'))
  )
    return
  const revision = ++badgeRevision
  try {
    const result = await api<Counts>('pendingCount', { includeIds: true })
    if (revision !== badgeRevision || !loggedIn()) return
    const { alarm, refresh } = sosChanges(counts.value, result)
    if (alarm) raiseSos()
    if (refresh) wake.value++
    counts.value = result
    countFailed.value = false
    if (!result.sos || result.unacknowledged?.length === 0) stopFlash()
  } catch {
    if (revision !== badgeRevision) return
    if (!loggedIn()) return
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
const raiseSos = () => raise('【紧急求助】')
function raise(label: string) {
  beep()
  if (flashTimer) return
  title = document.title
  flashTimer = window.setInterval(() => {
    document.title = document.title === title ? label + title : title
  }, 1000)
}
function stopFlash() {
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
  confirmed.length = 0
  queued.clear()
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
// The service ended the session (expired, disabled or replaced), possibly during a background
// refresh. Say so and stay visible: someone on duty must not think they are still receiving calls.
onSessionEnd((alerts) => {
  signOut()
  void MessagePlugin.warning({
    content: alerts ? '登录已失效，紧急求助提醒已停止，请立即重新登录' : '登录已失效，请重新登录',
    duration: 0,
    closeBtn: true,
  })
  if (alerts) raise('【已退出登录】')
})
watch(loggedIn, (now) => {
  if (!now) return
  stopFlash()
  MessagePlugin.closeAll()
})
// Keeps an SOS watcher signed in. A failed renewal is tried again well before the session ends.
const renewEvery = 45 * 60000
export function keepSession() {
  let renewedAt = Date.now()
  const timer = window.setInterval(() => {
    if (Date.now() - renewedAt < renewEvery || !loggedIn()) return
    renew().then(
      () => (renewedAt = Date.now()),
      () => undefined,
    )
  }, 5 * 60000)
  return () => window.clearInterval(timer)
}
// A list reload asked for while another task runs waits for it instead of being dropped;
// only the latest request for each list is kept. Other actions are dropped so a double click acts once.
type Route = typeof router.currentRoute.value
type Task = () => Promise<void>
const queued = new Map<string, { task: Task; route: Route }>()
// Changes the operator already confirmed. A background refresh must never swallow one, so each waits
// its turn, and runs even if the operator has moved to another page meanwhile.
const confirmed: { task: Task; route: Route }[] = []
export async function run(task: Task, { queue = false, key = '' } = {}) {
  const route = router.currentRoute.value
  if (busy.value) {
    if (queue) queued.set(key, { task, route })
    return
  }
  await start(task, route)
}
export async function commit(task: Task) {
  const route = router.currentRoute.value
  if (busy.value) confirmed.push({ task, route })
  else await start(task, route, true)
}
async function start(task: Task, route: Route, keep = false) {
  const signedIn = loggedIn()
  if (router.currentRoute.value === route) running.value = route
  try {
    await task()
  } catch (e) {
    // The session ended: its own message and the sign-in page say what happened.
    if (signedIn && !loggedIn()) return
    if (!keep && router.currentRoute.value !== route) return
    const msg =
      e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : '无法连接管理服务，请检查网络和配置'
    void MessagePlugin.error(msg)
  } finally {
    if (running.value === route) running.value = undefined
    const at = confirmed.findIndex((c) => c.route === route)
    const next = at < 0 ? undefined : confirmed.splice(at, 1)[0]
    if (next) void start(next.task, route, true)
    else {
      const waiting = [...queued].find(([, q]) => q.route === route)
      if (waiting) {
        queued.delete(waiting[0])
        if (router.currentRoute.value === route) void run(waiting[1].task)
      }
    }
  }
}
