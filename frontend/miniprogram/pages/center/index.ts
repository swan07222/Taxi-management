// 司机个人中心: service score, orders taken, completion and acceptance rates, recent ratings.
import { typeScale } from '../../services/display'
import { request, message } from '../../services/api'
import type { DriverCenter, RatingView } from '../../shared/contracts/orders'

const day = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(5, 10)
Page({
  data: {
    font: typeScale(),
    ready: false,
    error: '',
    stats: null as DriverCenter | null,
    online: '',
    ratings: [] as (RatingView & { day: string; starText: string })[],
    more: false,
  },
  onShow() {
    void this.load()
  },
  async load() {
    this.setData({ error: '' })
    try {
      const [stats, ratings] = await Promise.all([request('driverStats', {}), request('ratings', {})])
      this.setData({
        ready: true,
        stats,
        online: Math.floor(stats.onlineMinutes / 60) + ' 小时 ' + (stats.onlineMinutes % 60) + ' 分',
        ratings: ratings.map((r) => ({ ...r, day: day(r.createdAt), starText: '★'.repeat(r.stars) })),
        more: ratings.length >= 20,
      })
    } catch (e) {
      this.setData({ error: message(e) })
    }
  },
  async more() {
    const last = this.data.ratings[this.data.ratings.length - 1]
    if (!last) return
    const rows = await request('ratings', { before: last.createdAt }).catch(() => [])
    this.setData({
      ratings: [
        ...this.data.ratings,
        ...rows.map((r) => ({ ...r, day: day(r.createdAt), starText: '★'.repeat(r.stars) })),
      ],
      more: rows.length >= 20,
    })
  },
  help() {
    wx.navigateTo({ url: '/pages/help/index' })
  },
  papers() {
    wx.navigateTo({ url: '/pages/profile/index' })
  },
})
