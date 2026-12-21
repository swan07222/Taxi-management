Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { show: Boolean, title: String, options: Array, busy: Boolean },
  data: { selected: -1 },
  observers: {
    show() {
      this.setData({ selected: -1 })
    },
  },
  methods: {
    pick(e: WechatMiniprogram.TouchEvent) {
      this.setData({ selected: Number(e.currentTarget.dataset.i) })
    },
    confirm() {
      if (!this.data.busy && this.data.selected >= 0) this.triggerEvent('pick', { index: this.data.selected })
    },
    close() {
      this.triggerEvent('close')
    },
    noop() {},
  },
})
