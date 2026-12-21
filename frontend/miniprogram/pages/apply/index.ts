import { message, request } from '../../services/api'
import { signIn, switchRole } from '../../services/session'
import { typeScale } from '../../services/display'
import { vehicle } from '../../shared/domain/vehicle'
import { photoKinds, datedKinds, photoLabels, dateLabels, seatsInput } from '../../shared/domain/documents'
import { uploadAll } from '../../services/upload'

// Uploaded file IDs by local path, so a failed submit does not upload the same photo twice.
const uploaded: Record<string, string> = {}

const errors = {
  name: '请填写真实姓名，至少两个字',
  plate: '请检查车牌号，例如吉H12345',
  model: '请填写车辆品牌和型号',
}
Page({
  data: {
    font: typeScale(),
    ready: false,
    status: '',
    reason: '',
    phone: '',
    name: '',
    plate: '',
    model: '',
    seats: 5,
    seatOptions: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    photos: {} as Record<string, string>,
    expiry: {} as Record<string, string>,
    busy: false,
    error: '',
    field: '',
    refreshing: false,
  },
  onShow() {
    void this.refresh()
  },
  async refresh() {
    if (this.data.busy || this.data.refreshing) return
    this.setData({ refreshing: true, error: '' })
    try {
      const s = await signIn()
      if (!s.verified) return wx.reLaunch({ url: '/pages/entry/index' })
      this.setData({
        ready: true,
        phone: s.phone,
        status: s.driver ? 'approved' : s.application?.status || '',
        reason: s.application?.reason || '',
        plate: s.driver?.plate || this.data.plate,
        name: s.driver?.name || this.data.name,
      })
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ refreshing: false })
    }
  },
  input(e: WechatMiniprogram.Input) {
    const key = String(e.currentTarget.dataset.field)
    this.setData({ [key]: e.detail.value, field: '', error: '' })
  },
  photo(e: WechatMiniprogram.CustomEvent<{ kind: string; path: string }>) {
    this.setData({ photos: { ...this.data.photos, [e.detail.kind]: e.detail.path }, field: '', error: '' })
  },
  date(e: WechatMiniprogram.CustomEvent<{ kind: string; value: string }>) {
    this.setData({ expiry: { ...this.data.expiry, [e.detail.kind]: e.detail.value }, field: '', error: '' })
  },
  seat(e: WechatMiniprogram.PickerChange) {
    this.setData({ seats: this.data.seatOptions[Number(e.detail.value)] || 5 })
  },
  drive() {
    switchRole('driver')
  },
  back() {
    wx.navigateBack()
  },
  async submit() {
    if (this.data.busy || this.data.refreshing || !['', 'rejected'].includes(this.data.status)) return
    const result = vehicle(this.data.name, this.data.plate, this.data.model)
    if (result.field) return this.setData({ field: result.field, error: errors[result.field] })
    const { name, plate, vehicleModel: model } = result.fields
    const missingPhoto = photoKinds.find((k) => !this.data.photos[k])
    if (missingPhoto)
      return this.setData({ field: missingPhoto, error: '请上传' + photoLabels[missingPhoto] })
    const missingDate = datedKinds.find((k) => !this.data.expiry[k])
    if (missingDate)
      return this.setData({ field: missingDate, error: '请选择' + dateLabels[missingDate] + '有效期' })
    const seats = seatsInput(this.data.seats)
    this.setData({ busy: true, field: '', error: '', name, model, plate })
    try {
      const photos = await uploadAll(this.data.photos, uploaded)
      await request('apply', { name, plate, model, seats, photos, expiry: this.data.expiry })
      this.setData({ status: 'pending', reason: '' })
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
})
