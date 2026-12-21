import { photoKinds, datedKinds, photoLabels, dateLabels, today } from '../../shared/domain/documents'
import { choosePhoto } from '../../services/upload'

// Photo tiles and end dates for driver papers. The page owns the values and uploads on submit.
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    photos: { type: Object, value: {} }, // kind -> local path or cloud file ID
    expiry: { type: Object, value: {} }, // kind -> YYYY-MM-DD
    kinds: { type: Array, value: [...photoKinds] },
    dates: { type: Array, value: [...datedKinds] },
    invalid: String,
  },
  // The earliest end date the server accepts: today in China time, taken when the form appears.
  data: { photoLabels, dateLabels, start: today(Date.now()) },
  lifetimes: {
    attached() {
      this.setData({ start: today(Date.now()) })
    },
  },
  // A form left open overnight must not offer yesterday.
  pageLifetimes: {
    show() {
      const start = today(Date.now())
      if (start !== this.data.start) this.setData({ start })
    },
  },
  methods: {
    async pick(e: WechatMiniprogram.TouchEvent) {
      const kind = String(e.currentTarget.dataset.kind)
      const path = await choosePhoto()
      if (path) this.triggerEvent('photo', { kind, path })
    },
    date(e: WechatMiniprogram.PickerChange) {
      this.triggerEvent('date', { kind: String(e.currentTarget.dataset.kind), value: String(e.detail.value) })
    },
  },
})
