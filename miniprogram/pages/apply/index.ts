import { message, request } from '../../services/api'
import { signIn, switchRole } from '../../services/session'
import { typeScale } from '../../services/display'
export function validate(name: string, plate: string, model: string) {
  if (name.length < 2 || name.length > 30) return { field: 'name', error: '请填写真实姓名，至少两个字' }
  if (!/^[\u4e00-\u9fa5][A-Z][A-Z0-9·]{5,7}$/.test(plate))
    return { field: 'plate', error: '请检查车牌号，例如吉H12345' }
  if (model.length < 2 || model.length > 50) return { field: 'model', error: '请填写车辆品牌和型号' }
  return null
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
  drive() {
    switchRole('driver')
  },
  back() {
    wx.navigateBack()
  },
  async submit() {
    if (this.data.busy || this.data.refreshing || !['', 'rejected'].includes(this.data.status)) return
    const name = this.data.name.trim(),
      model = this.data.model.trim(),
      plate = this.data.plate.replace(/\s/g, '').toUpperCase()
    const problem = validate(name, plate, model)
    if (problem) return this.setData(problem)
    this.setData({ busy: true, field: '', error: '', name, model, plate })
    try {
      await request('apply', { name, plate, model })
      this.setData({ status: 'pending', reason: '' })
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
})
