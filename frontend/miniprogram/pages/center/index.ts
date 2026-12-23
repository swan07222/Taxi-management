// 司机个人中心: service score, orders taken, completion and acceptance rates, recent ratings.
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { request, message, toast } from '../../services/api'
import type { DriverCenter, RatingView } from '../../shared/contracts/orders'

const day = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(5, 10)
const page = 20
type Shown = Omit<RatingView, 'tags'> & { tags: string; day: string; starText: string }
// The server's ids ("createdAt-rank") are stable, so the last row is the cursor for the next page.
const shown = (rows: RatingView[]): Shown[] =>
  rows.map((r) => ({
    ...r,
    // An array would print with ASCII commas in WXML.
    tags: (r.tags || []).join('、'),
    day: day(r.createdAt),
    starText: '★'.repeat(r.stars),
  }))
let loadingMore = false
// Bumped by every full reload so a late "more" page is not appended to a newer list.
let generation = 0
Page({
  data: {
    font: pageStyle(),
    dark: isDark(),
    ready: false,
    error: '',
    stats: null as DriverCenter | null,
    online: '',
    ratings: [] as Shown[],
    more: false,
    loadingMore: false,
  },
  onShow() {
    syncTheme(this)
    void this.load()
  },
  async load() {
    generation++
    this.setData({ error: '' })
    try {
      const [stats, ratings] = await Promise.all([request('driverStats', {}), request('ratings', {})])
      this.setData({
        ready: true,
        stats,
        online: Math.floor(stats.onlineMinutes / 60) + ' 小时 ' + (stats.onlineMinutes % 60) + ' 分',
        ratings: shown(ratings),
        more: ratings.length >= page,
      })
    } catch (e) {
      this.setData({ error: message(e) })
    }
  },
  async more() {
    const list = this.data.ratings
    if (loadingMore || !list.length) return
    loadingMore = true
    const current = generation
    this.setData({ loadingMore: true })
    try {
      const last = list[list.length - 1]
      const rows = await request('ratings', { before: { createdAt: last.createdAt, id: last.id } })
      // A reload replaced the list meanwhile: this page belongs to the old one.
      if (current !== generation) return
      this.setData({
        ratings: [...list, ...shown(rows)],
        more: rows.length >= page,
      })
    } catch (e) {
      // Keep "more" so the driver can try again.
      toast(message(e))
    } finally {
      loadingMore = false
      this.setData({ loadingMore: false })
    }
  },
  feed() {
    wx.navigateTo({ url: '/pages/feed/index?driver=1' })
  },
  help() {
    wx.navigateTo({ url: '/pages/help/index' })
  },
  papers() {
    wx.navigateTo({ url: '/pages/profile/index' })
  },
})
