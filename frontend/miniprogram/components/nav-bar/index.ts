Component({
  options: { multipleSlots: true, styleIsolation: 'apply-shared' },
  properties: { floating: Boolean, title: { type: String, value: '金达莱出行' } },
  data: { top: 26, right: 100 },
  lifetimes: {
    attached() {
      this.measure()
    },
  },
  pageLifetimes: {
    resize() {
      this.measure()
    },
  },
  methods: {
    measure() {
      const rect = wx.getMenuButtonBoundingClientRect()
      const width = wx.getWindowInfo().windowWidth
      this.setData({
        top: rect.top ? Math.max(0, rect.top + (rect.height - 44) / 2) : 26,
        right: rect.left ? width - rect.left + 3 : 100,
      })
    },
  },
})
