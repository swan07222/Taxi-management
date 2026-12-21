// 行程分享: someone the passenger sent the link to follows the car until the trip ends.
import { typeScale } from '../../services/display'
import { request, message, codeOf } from '../../services/api'
import { labels } from '../../shared/domain/dispatch'
import type { SharedTrip } from '../../shared/contracts/orders'

// Only a lost connection is worth asking again; an expired or invalid link stays expired.
const retryable = ['NETWORK', 'INTERNAL', 'RATE_LIMITED']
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
    font: typeScale(),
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
          ? [{ id: 1, ...trip.location, iconPath: '/assets/driver.png', width: 34, height: 34 }]
          : [],
        updated: trip.updatedAt ? new Date(trip.updatedAt + 8 * 3600000).toISOString().slice(11, 16) : '',
      })
    } catch (e) {
      if (current !== generation) return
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
