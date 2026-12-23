import { config } from '../../config'
import { message, request, subscribe } from '../../services/api'
import { signIn, switchRole } from '../../services/session'
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { vehicle } from '../../shared/domain/vehicle'
import { seatsInput } from '../../shared/domain/documents'
import type { ApplicationView } from '../../shared/contracts/orders'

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
  // A rejected applicant corrects the earlier form instead of starting again.
  async prefill() {
    let a: ApplicationView
    try {
      a = await request('application', {})
    } catch {
      return // The form still works without the earlier answers.
    }
    // Staff stopped this driver: a new application would be refused.
    if (stopped(a.status)) return this.setData({ status: 'disabled' })
    const areas = a.areas || []
    const update: Record<string, unknown> = {
      areas,
      areaNames: areas.map((x) => x.name),
      reason: a.reason || this.data.reason,
    }
    if (!filled && (a.status === 'rejected' || a.status === 'pending')) {
      filled = true
      Object.assign(update, {
        name: a.name || this.data.name,
        plate: a.plate || this.data.plate,
        model: a.model || this.data.model,
        seats: a.seats || this.data.seats,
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
    const areas = this.data.areas
    const area = areas[this.data.areaIndex]
    if (areas.length && !area) return this.setData({ field: 'area', error: '请选择服务区域' })
    const seats = seatsInput(this.data.seats)
    // Must be asked inside this tap; the application is sent whatever the answer is.
    const asked = subscribe(config.reviewTemplateId)
    this.setData({ busy: true, field: '', error: '', name, model, plate })
    try {
      await asked
      await request('apply', {
        name,
        plate,
        model,
        seats,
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
