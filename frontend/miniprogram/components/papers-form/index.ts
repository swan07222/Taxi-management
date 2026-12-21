import { photoKinds, datedKinds, photoLabels, dateLabels } from '../../shared/domain/documents'
import { choosePhoto } from '../../services/upload'

// Photo tiles and end dates for driver papers. The page owns the values and uploads on submit.
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    photos: { type: Object, value: {} }, // kind -> local path or '已上传'
    expiry: { type: Object, value: {} }, // kind -> YYYY-MM-DD
    kinds: { type: Array, value: [...photoKinds] },
    dates: { type: Array, value: [...datedKinds] },
    invalid: String,
  },
  data: { photoLabels, dateLabels, start: new Date().toISOString().slice(0, 10) },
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
