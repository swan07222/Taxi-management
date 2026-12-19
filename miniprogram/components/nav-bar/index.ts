// Custom navigation bar that keeps clear of the WeChat capsule button.
Component({
  options: { multipleSlots: true, styleIsolation: 'apply-shared' },
  properties: { title: { type: String, value: '金达莱出行' } },
  data: { top: 26, height: 34, right: 100 },
  lifetimes: {
    attached() {
      const r = wx.getMenuButtonBoundingClientRect()
      this.setData({ top: r.top || 26, height: r.height || 34, right: r.width ? r.width + 24 : 100 })
    },
  },
})
