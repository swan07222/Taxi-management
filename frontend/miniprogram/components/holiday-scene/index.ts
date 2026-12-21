import { holidayAt, untilBeijingMidnight, type Holiday } from '../../shared/domain/holidays'

// Timers belong to individual visible instances, never to the trip or dispatch controller.
const timers = new WeakMap<object, ReturnType<typeof setTimeout>>()
function stop(instance: object) {
  clearTimeout(timers.get(instance))
  timers.delete(instance)
}

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { variant: String },
  data: { scene: null as Holiday | null },
  lifetimes: {
    attached() {
      this.refresh()
    },
    detached() {
      stop(this)
    },
  },
  pageLifetimes: {
    show() {
      this.refresh()
    },
    hide() {
      stop(this)
    },
  },
  methods: {
    refresh() {
      stop(this)
      if (wx.getStorageSync('holiday-off') === true) {
        if (this.data.scene) this.setData({ scene: null })
        return
      }
      const now = Date.now()
      const scene = holidayAt(now)
      if (scene?.id !== this.data.scene?.id) this.setData({ scene })
      timers.set(
        this,
        setTimeout(() => this.refresh(), untilBeijingMidnight(now)),
      )
    },
    failed(event: WechatMiniprogram.CustomEvent) {
      if (event.currentTarget.dataset.id === this.data.scene?.id) this.setData({ scene: null })
    },
  },
})
