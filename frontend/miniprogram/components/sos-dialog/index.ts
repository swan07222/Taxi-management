import { simulator } from '../../services/api'
import { sosAddress } from '../../services/device'
import type { Place } from '../../shared/domain/dispatch'

Component({
  options: { styleIsolation: 'apply-shared' },
  data: {
    preview: !!simulator,
    address: '正在获取位置…',
    closed: false,
    fix: null as { point: Place; at: number } | null,
  },
  lifetimes: {
    attached() {
      void sosAddress((point: Place) => {
        if (!this.data.closed) this.data.fix = { point, at: Date.now() }
      }).then((address) => {
        if (!this.data.closed) this.setData({ address })
      })
    },
    // Removed without a choice (for example the page closed it): a late address must not repaint it.
    detached() {
      this.data.closed = true
    },
  },
  methods: {
    decide(e: WechatMiniprogram.TouchEvent) {
      if (this.data.closed) return
      this.setData({ closed: true })
      const { fix } = this.data
      this.triggerEvent('decision', {
        choice: e.currentTarget.dataset.choice,
        location: fix && Date.now() - fix.at < 30000 ? fix.point : undefined,
      })
    },
  },
})
