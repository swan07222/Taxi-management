import { message, request } from '../../services/api'
import { signIn, switchRole } from '../../services/session'
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { vehicle } from '../../shared/domain/vehicle'
import {
  photoKinds,
  datedKinds,
  photoLabels,
  dateLabels,
  seatsInput,
  today,
} from '../../shared/domain/documents'
import { uploadAll } from '../../services/upload'
import type { ApplicationView } from '../../shared/contracts/orders'

// Uploaded file IDs by local path, so a failed submit does not upload the same photo twice.
// Photos already on the server map to themselves and are sent again as they are.
const uploaded: Record<string, string> = {}
// The earlier application fills the form once; later shows (such as after picking a photo) keep edits.
let filled = false

// A driver record that exists but is not usable: only staff can restore it.
function stopped(status: string | undefined) {
  return status === 'disabled' || status === 'active'
}
const errors = {
  name: '请填写真实姓名，至少两个字',
  plate: '请检查车牌号，例如吉H12345',
  model: '请填写车辆品牌和型号',
}
Page({
  data: {
    font: pageStyle(),
    dark: isDark(),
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
    areas: [] as { id: string; name: string }[],
    areaNames: [] as string[],
    areaIndex: -1,
  },
  onLoad() {
    filled = false
  },
  onShow() {
    syncTheme(this)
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
        status: s.driver
          ? 'approved'
          : stopped(s.application?.status)
            ? 'disabled'
            : s.application?.status || '',
        reason: s.application?.reason || '',
        plate: s.driver?.plate || this.data.plate,
        name: s.driver?.name || this.data.name,
      })
      if (!s.driver) await this.prefill()
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ refreshing: false })
    }
  },
  // A rejected applicant corrects the earlier form instead of starting again; photos stay uploaded.
  async prefill() {
    let a: ApplicationView
    try {
      a = await request('application', {})
    } catch {
      return // The form still works without the earlier answers.
    }
    // Staff stopped this driver: a new application would be refused after uploading every photo.
    if (stopped(a.status)) return this.setData({ status: 'disabled' })
    const areas = a.areas || []
    const update: Record<string, unknown> = {
      areas,
      areaNames: areas.map((x) => x.name),
      reason: a.reason || this.data.reason,
    }
    if (!filled && (a.status === 'rejected' || a.status === 'pending')) {
      filled = true
      const photos: Record<string, string> = {}
      for (const [kind, id] of Object.entries(a.photos || {})) {
        if (!id) continue
        photos[kind] = id
        uploaded[kind + ':' + id] = id
      }
      Object.assign(update, {
        name: a.name || this.data.name,
        plate: a.plate || this.data.plate,
        model: a.model || this.data.model,
        seats: a.seats || this.data.seats,
        photos: { ...photos, ...this.data.photos },
        expiry: { ...a.expiry, ...this.data.expiry },
      })
    }
    const index = areas.findIndex((x) => x.id === a.areaId)
    if (this.data.areaIndex < 0 || this.data.areaIndex >= areas.length) update.areaIndex = index
    this.setData(update)
  },
  area(e: WechatMiniprogram.PickerChange) {
    this.setData({ areaIndex: Number(e.detail.value), field: '', error: '' })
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
  service() {
    wx.navigateTo({ url: '/pages/help/index' })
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
    // Dates kept from an earlier application may have passed since; catch that before uploading.
    const day = today(Date.now())
    const pastDate = datedKinds.find((k) => this.data.expiry[k] < day)
    if (pastDate)
      return this.setData({ field: pastDate, error: dateLabels[pastDate] + '已过期，请重新选择有效期' })
    const areas = this.data.areas
    const area = areas[this.data.areaIndex]
    if (areas.length && !area) return this.setData({ field: 'area', error: '请选择服务区域' })
    const seats = seatsInput(this.data.seats)
    this.setData({ busy: true, field: '', error: '', name, model, plate })
    try {
      const photos = await uploadAll(this.data.photos, uploaded)
      await request('apply', {
        name,
        plate,
        model,
        seats,
        photos,
        expiry: this.data.expiry,
        ...(area ? { areaId: area.id } : {}),
      })
      this.setData({ status: 'pending', reason: '' })
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
})
