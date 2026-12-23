// 动态: what the platform and approved drivers have posted. Everyone can read it; drivers can also
// post, and a post is shown to others only after staff approve it in the console.
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { request, toast, message } from '../../services/api'
import { markSeen } from '../../services/feed-seen'
import type { FeedPost } from '../../shared/contracts/orders'

const maxLength = 500
const statusText: Record<string, string> = {
  pending: '待审核',
  published: '已展示',
  rejected: '未通过',
  withdrawn: '已撤回',
}
// Beijing time, with today and yesterday said in words.
export function day(ms: number, now = Date.now()) {
  const iso = (at: number) => new Date(at + 8 * 3600000).toISOString()
  const date = iso(ms).slice(0, 10)
  const clock = iso(ms).slice(11, 16)
  if (date === iso(now).slice(0, 10)) return '今天 ' + clock
  if (date === iso(now - 86400000).slice(0, 10)) return '昨天 ' + clock
  return date + ' ' + clock
}
const view = (p: FeedPost) => ({
  ...p,
  time: day(p.createdAt),
  statusText: p.status ? statusText[p.status] : '',
  // The avatar shows the first character of the author's name.
  initial: p.author.slice(0, 1),
  canWithdraw: p.status === 'pending' || p.status === 'published',
})
// Bumped by every reload, so an older page that arrives late cannot overwrite the new list.
let generation = 0
Page({
  data: {
    font: pageStyle(),
    dark: isDark(),
    driver: false,
    ready: false,
    error: '',
    items: [] as ReturnType<typeof view>[],
    more: false,
    loadingMore: false,
    mine: [] as ReturnType<typeof view>[],
    draft: '',
    // Drivers switch between everyone's posts and their own; the text box opens on request.
    tab: 'all',
    composing: false,
    busy: false,
    maxLength,
  },
  onLoad(query: Record<string, string | undefined>) {
    // The driver's entry (服务分 → 动态) opens it with ?driver=1; passengers use the tab bar.
    this.setData({ driver: query.driver === '1' })
  },
  onShow() {
    syncTheme(this)
    void this.load()
  },
  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh())
  },
  async load() {
    const current = ++generation
    this.setData({ error: '' })
    try {
      const [feed, mine] = await Promise.all([
        request('feed', {}),
        this.data.driver ? request('myPosts', {}) : Promise.resolve([] as FeedPost[]),
      ])
      if (current !== generation) return
      this.setData({ ready: true, items: feed.items.map(view), more: feed.more, mine: mine.map(view) })
      if (feed.items.length) markSeen(feed.items[0].createdAt)
    } catch (e) {
      if (current === generation) this.setData({ error: message(e) })
    }
  },
  async loadMore() {
    const { items, more, loadingMore } = this.data
    const last = items[items.length - 1]
    if (!more || loadingMore || !last) return
    const current = generation
    this.setData({ loadingMore: true })
    try {
      const feed = await request('feed', { before: { createdAt: last.createdAt, id: last.id } })
      if (current !== generation) return
      this.setData({ items: items.concat(feed.items.map(view)), more: feed.more })
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ loadingMore: false })
    }
  },
  onReachBottom() {
    void this.loadMore()
  },
  showTab(e: WechatMiniprogram.TouchEvent) {
    this.setData({ tab: String(e.currentTarget.dataset.tab) })
  },
  compose() {
    this.setData({ composing: !this.data.composing })
  },
  draftInput(e: WechatMiniprogram.Input) {
    this.setData({ draft: e.detail.value })
  },
  async submit() {
    const content = this.data.draft.trim()
    if (this.data.busy) return
    if (!content) return toast('请输入要发布的内容')
    this.setData({ busy: true })
    try {
      await request('postFeed', { content })
      toast('已提交，审核通过后会展示给大家')
      this.setData({ draft: '', composing: false, tab: 'mine' })
      await this.load()
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ busy: false })
    }
  },
  withdraw(e: WechatMiniprogram.TouchEvent) {
    const id = String(e.currentTarget.dataset.id)
    wx.showModal({
      title: '撤回这条动态？',
      content: '撤回后其他人将看不到它。',
      confirmText: '撤回',
      success: async (r) => {
        if (!r.confirm) return
        try {
          await request('withdrawPost', { id })
          await this.load()
        } catch (err) {
          toast(message(err))
        }
      },
    })
  },
})
