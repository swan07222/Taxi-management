// Drop-in for the icons this app uses: <app-icon name="call" size="40rpx" color="var(--brand)"/>.
// color is one of the design tokens (var(--ink), var(--ink-3), var(--brand), var(--on-brand),
// var(--danger), var(--ink-2)); pass dark on pages showing .theme-dark.
import { src } from './glyphs'

Component({
  properties: {
    name: { type: String, value: '' },
    size: { type: String, value: '40rpx' },
    color: { type: String, value: '' },
    dark: { type: Boolean, value: false },
  },
  data: { src: '' },
  lifetimes: {
    attached() {
      this.update()
    },
  },
  observers: {
    'name, color, dark'() {
      this.update()
    },
  },
  methods: {
    update() {
      const { name, color, dark } = this.data as unknown as { name: string; color: string; dark: boolean }
      const next = src(name, color, dark)
      if (next !== this.data.src) this.setData({ src: next })
    },
  },
})
