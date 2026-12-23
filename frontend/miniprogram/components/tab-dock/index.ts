import { hasUnread } from '../../services/feed-seen'

const account = '/pages/account/index'
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    active: { type: String, value: 'home' },
    driver: Boolean,
    action: String,
    // Leaves out the raised button, for a page with its own call button (助老模式).
    plain: Boolean,
  },
  data: { unread: false },
  lifetimes: {
    attached() {
      void this.checkFeed()
    },
  },
  pageLifetimes: {
    show() {
      void this.checkFeed()
    },
  },
  methods: {
    async checkFeed() {
      // Only passengers have the 动态 tab, and opening that page reads everything.
      if (this.data.driver || this.data.active === 'service') return this.setData({ unread: false })
      this.setData({ unread: await hasUnread() })
    },
    go(e: WechatMiniprogram.TouchEvent) {
      const to = e.currentTarget.dataset.to
      const { active, driver } = this.data
      if (to === active) return
      if (to === 'home') {
        const url = driver ? '/pages/driver/index' : '/pages/passenger/index'
        const pages = getCurrentPages()
        const delta = pages.length - 1 - pages.findIndex((p) => '/' + p.route === url)
        if (delta > 0 && delta < pages.length) return wx.navigateBack({ delta })
        return wx.reLaunch({ url })
      }
      const url =
        to === 'me'
          ? account
          : to === 'trips'
            ? account + '?page=' + (driver ? 'jobs' : 'history')
            : driver
              ? '/pages/center/index'
              : '/pages/feed/index'
      if (active === 'home') wx.navigateTo({ url })
      else {
        // Go back to the page when it is already open, so switching tabs does not pile up pages.
        const [route, query = ''] = url.slice(1).split('?page=')
        const pages = getCurrentPages()
        const at = pages.findIndex((p) => p.route === route && (p.options?.page || '') === query)
        if (at >= 0 && at < pages.length - 1) wx.navigateBack({ delta: pages.length - 1 - at })
        else wx.redirectTo({ url })
      }
    },
  },
})
