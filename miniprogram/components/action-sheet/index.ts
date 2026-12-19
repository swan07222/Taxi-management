Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { show: Boolean, title: String, options: Array },
  methods: {
    pick(e: WechatMiniprogram.TouchEvent) {
      this.triggerEvent('pick', { index: Number(e.currentTarget.dataset.i) })
    },
    close() {
      this.triggerEvent('close')
    },
    noop() {},
  },
})
