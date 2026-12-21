import { simulator } from '../../services/api'
import { sosAddress } from '../../services/device'

Component({
  options: { styleIsolation: 'apply-shared' },
  data: { preview: !!simulator, address: '正在获取位置…', closed: false },
  lifetimes: {
    attached() {
      void sosAddress().then((address) => {
        if (!this.data.closed) this.setData({ address })
      })
    },
  },
  methods: {
    decide(e: WechatMiniprogram.TouchEvent) {
      if (this.data.closed) return
      this.setData({ closed: true })
      this.triggerEvent('decision', { choice: e.currentTarget.dataset.choice })
    },
  },
})
