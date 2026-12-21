// A completed slide or a tap on the label opens the passenger page's confirmation dialog.
const positions = new WeakMap<object, number>()
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    label: { type: String, value: '滑动取消叫车' },
    busy: { type: String, value: '正在更新…' },
    disabled: { type: Boolean, value: false },
  },
  data: { x: 0 },
  methods: {
    confirm() {
      if (!this.data.disabled) this.triggerEvent('confirm')
    },
    move(e: WechatMiniprogram.CustomEvent<{ x: number }>) {
      positions.set(this, e.detail.x)
    },
    release() {
      const query = this.createSelectorQuery()
      query.select('.sc-track').boundingClientRect()
      query.exec(([track]: [{ width: number } | null]) => {
        const reach = (track?.width ?? 0) - 56
        const confirmed = reach > 0 && (positions.get(this) ?? 0) >= reach * 0.8
        // Setting the same x again would not move the thumb, so go through the current position.
        this.setData({ x: positions.get(this) ?? 0 }, () => this.setData({ x: 0 }))
        positions.set(this, 0)
        if (confirmed) this.confirm()
      })
    },
  },
})
