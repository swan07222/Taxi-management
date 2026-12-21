import { isDark, onTheme } from '../../services/display'
import { src } from './glyphs'

const stops = new WeakMap<object, () => void>()
Component({
  properties: {
    name: { type: String, value: '' },
    size: { type: String, value: '40rpx' },
    color: { type: String, value: '' },
  },
  data: { src: '' },
  lifetimes: {
    attached() {
      stops.set(
        this,
        onTheme(() => this.update()),
      )
      this.update()
    },
    detached() {
      stops.get(this)?.()
    },
  },
  pageLifetimes: {
    show() {
      this.update()
    },
  },
  observers: {
    'name, color'() {
      this.update()
    },
  },
  methods: {
    update() {
      const { name, color } = this.data as unknown as { name: string; color: string }
      const next = src(name, color, isDark())
      if (next !== this.data.src) this.setData({ src: next })
    },
  },
})
