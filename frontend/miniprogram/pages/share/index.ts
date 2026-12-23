// 行程分享: someone the passenger sent the link to follows the car until the trip ends.
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { request, message, codeOf } from '../../services/api'
import { labels } from '../../shared/domain/dispatch'
import type { SharedTrip } from '../../shared/contracts/orders'

// Only a lost connection is worth asking again; an expired or invalid link stays expired.
const retryable = ['NETWORK', 'INTERNAL', 'RATE_LIMITED']
// Older servers only show a shared trip to someone signed up in this Mini Program. That can change
// on the viewer's side, so explain it and let them try again instead of blaming their account.
const signUpNeeded = ['UNAUTHENTICATED', 'PHONE_REQUIRED']
export const signUpMessage = '查看行程需要先在金达莱出行绑定手机号。绑定后回到此页，点「重新加载」。'
const every = 15000
let timer: number | undefined
let token = ''
// Bumped on hide so a reply that arrives after the page left is dropped.
let generation = 0
let loading = false
let failures = 0
function schedule(load: () => void, delay: number) {
  clearTimeout(timer)
  timer = setTimeout(load, delay) as unknown as number
}
function halt() {
  generation++
  clearTimeout(timer)
  timer = undefined
  loading = false
}
Page({
  data: {
    font: pageStyle(),
    dark: isDark(),
    ready: false,
    error: '',
    // An expired or invalid link cannot recover, so only a lost connection offers 重新加载.
    canRetry: false,
    stale: '',
    trip: null as SharedTrip | null,
    status: '',
    markers: [] as unknown[],
    updated: '',
  },
  onLoad(query: Record<string, string | undefined>) {
    token = query.token || ''
  },
  onShow() {
    syncTheme(this)
    halt()
    failures = 0
    void this.load()
  },
  onHide() {
    halt()
  },
  onUnload() {
    halt()
  },
  retry() {
    halt()
    failures = 0
    this.setData({ error: '', canRetry: false })
    void this.load()
  },
  async load() {
    if (!token) return this.setData({ error: '分享链接无效' })
    if (loading) return
    loading = true
    const current = generation
    const next = () => void this.load()
    try {
      const trip = await request('shared', { token })
      if (current !== generation) return
      failures = 0
      // The car is shown until the trip ends; after that one last snapshot stays on screen.
      if (['pending', 'accepted', 'arrived', 'riding'].includes(trip.status)) schedule(next, every)
      this.setData({
        ready: true,
        error: '',
        stale: '',
        trip,
        status: trip.status === 'riding' ? '行程中' : labels[trip.status],
        markers: trip.location
          ? [
              {
                id: 1,
                ...trip.location,
                iconPath: '/assets/driver.png',
                width: 25,
                height: 44,
                anchor: { x: 0.5, y: 0.5 },
              },
            ]
          : [],
        updated:
          trip.location && trip.updatedAt
            ? new Date(trip.updatedAt + 8 * 3600000).toISOString().slice(11, 16)
            : '',
      })
    } catch (e) {
      if (current !== generation) return
      if (signUpNeeded.includes(codeOf(e)))
        return this.setData({ ready: false, error: signUpMessage, canRetry: true, stale: '' })
      if (!retryable.includes(codeOf(e)))
        return this.setData({ ready: false, error: message(e), canRetry: false, stale: '' })
      failures++
      schedule(next, Math.min(120000, every * 2 ** Math.min(failures - 1, 3)))
      if (this.data.ready) this.setData({ stale: '网络不稳定，车辆位置可能不是最新' })
      else this.setData({ error: message(e), canRetry: true })
    } finally {
      if (current === generation) loading = false
    }
  },
})
