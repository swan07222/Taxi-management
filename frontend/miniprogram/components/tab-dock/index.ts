const account = '/pages/account/index'
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    active: { type: String, value: 'home' },
    driver: Boolean,
    action: String,
  },
  methods: {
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
              : '/pages/help/index'
      if (active === 'home') wx.navigateTo({ url })
      else wx.redirectTo({ url })
    },
  },
})
