// 行程分享: someone the passenger sent the link to follows the car until the trip ends.
import { typeScale } from '../../services/display'
import { request, message } from '../../services/api'
import { labels } from '../../shared/domain/dispatch'
import type { SharedTrip } from '../../shared/contracts/orders'

let timer: number | undefined
let token = ''
Page({
  data: {
    font: typeScale(),
    ready: false,
    error: '',
    trip: null as SharedTrip | null,
    status: '',
    markers: [] as unknown[],
    updated: '',
  },
  onLoad(query: Record<string, string | undefined>) {
    token = query.token || ''
  },
  onShow() {
    void this.load()
    timer = setInterval(() => void this.load(), 15000) as unknown as number
  },
  onHide() {
    clearInterval(timer)
  },
  onUnload() {
    clearInterval(timer)
  },
  async load() {
    if (!token) return this.setData({ error: '分享链接无效' })
    try {
      const trip = await request('shared', { token })
      const live = ['accepted', 'arrived', 'riding'].includes(trip.status)
      if (!live) clearInterval(timer)
      this.setData({
        ready: true,
        error: '',
        trip,
        status: trip.status === 'riding' ? '行程中' : labels[trip.status],
        markers: trip.location
          ? [{ id: 1, ...trip.location, iconPath: '/assets/driver.png', width: 34, height: 34 }]
          : [],
        updated: trip.updatedAt ? new Date(trip.updatedAt + 8 * 3600000).toISOString().slice(11, 16) : '',
      })
    } catch (e) {
      clearInterval(timer)
      this.setData({ error: message(e) })
    }
  },
})
