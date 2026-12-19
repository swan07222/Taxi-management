// Driver application: the user fills in vehicle details; an administrator approves or rejects.
import { message, request, toast } from '../../services/api'
import { signIn } from '../../services/session'

Page({
  data: { ready: false, status: '', reason: '', phone: '', name: '', plate: '', model: '', busy: false },
  async onShow() {
    try {
      const s = await signIn()
      if (s.driver) {
        toast('您已是认证司机')
        wx.navigateBack()
        return
      }
      this.setData({
        ready: true,
        phone: s.phone,
        status: s.application?.status || '',
        reason: s.application?.reason || '',
      })
    } catch (e) {
      toast(message(e))
    }
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ [String(e.currentTarget.dataset.field)]: e.detail.value })
  },
  edit() {
    this.setData({ status: '' })
  },
  async submit() {
    const { name, plate, model, busy } = this.data
    if (busy) return
    if (name.trim().length < 2) return toast('请填写真实姓名')
    if (!plate.trim()) return toast('请填写车牌号')
    if (model.trim().length < 2) return toast('请填写车型')
    this.setData({ busy: true })
    try {
      await request('apply', { name, plate, model })
      this.setData({ status: 'pending', reason: '' })
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ busy: false })
    }
  },
})
