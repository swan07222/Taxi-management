Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    show: Boolean,
    emergency: Boolean,
    title: String,
    options: Array,
    busy: Boolean,
    hint: { type: String, value: '取消后将通知乘客，您将继续听单。' },
    confirmText: { type: String, value: '确认取消订单' },
  },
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
    sos() {
      this.triggerEvent('sos')
    },
    noop() {},
  },
})
