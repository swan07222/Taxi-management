import { request, simulator, toast, message } from '../../services/api'
import { config } from '../../config'
import { labels } from '../../services/dispatch'
import { driverSteps } from '../../services/guide'
import { current, forget, preferredRole, signIn, switchRole } from '../../services/session'
import type { Session } from '../../services/contract'

const sections: Record<string, string> = {
  guide: '使用说明',
  history: '我的行程',
  feedback: '意见反馈',
  service: '服务协议',
  privacy: '隐私政策',
}
// Client-supplied texts go into deployment config; until then a placeholder is shown.
const pending = '运营方正在准备正式文本，上线前将在此展示。'

Page({
  data: {
    ready: false,
    page: '',
    role: 'passenger',
    phone: '',
    driverName: '',
    plate: '',
    count: 0,
    isDriver: false,
    application: '',
    message: '',
    more: false,
    busy: false,
    resettable: !!simulator,
    version: wx.getAccountInfoSync().miniProgram.version || '开发版',
    agreement: config.agreement || pending,
    steps: driverSteps,
    items: [] as { id: string; name: string; label: string; time: string; end: string }[],
  },
  async onLoad({ page }) {
    if (page) {
      this.setData({ ready: true })
      this.open({ currentTarget: { dataset: { page } } } as unknown as WechatMiniprogram.TouchEvent)
      return
    }
    try {
      this.fill(current() || (await signIn()))
    } catch (e) {
      toast(message(e))
      wx.navigateBack()
    }
  },
  fill(s: Session) {
    const role = s.driver ? preferredRole() : 'passenger'
    const a = s.application
    this.setData({
      ready: true,
      role,
      phone: s.phone,
      isDriver: !!s.driver,
      driverName: s.driver?.name || '',
      plate: s.driver?.plate || '',
      count: s.driver?.count || 0,
      application: a ? (a.status === 'pending' ? '审核中' : '未通过') : '',
    })
  },
  open(e: WechatMiniprogram.TouchEvent) {
    const page = String(e.currentTarget.dataset.page || '')
    if (page === 'privacy' && !simulator) {
      wx.openPrivacyContract({})
      return
    }
    wx.setNavigationBarTitle({ title: sections[page] || '我的' })
    this.setData({ page })
    if (page === 'history') {
      this.setData({ items: [] })
      void this.history()
    }
  },
  back() {
    wx.setNavigationBarTitle({ title: '我的' })
    this.setData({ page: '' })
  },
  apply() {
    wx.navigateTo({ url: '/pages/apply/index' })
  },
  swap() {
    switchRole(this.data.role === 'driver' ? 'passenger' : 'driver')
  },
  async history() {
    if (this.data.busy) return
    this.setData({ busy: true })
    try {
      const rows = await request('history', { offset: this.data.items.length })
      this.setData({
        more: rows.length === 20,
        items: [
          ...this.data.items,
          ...rows.map((o) => ({
            id: o._id,
            name: o.pickupAddress,
            label: labels[o.status],
            time: new Date(o.createdAt).toLocaleString('zh-CN'),
            end: o.destinationAddress || '',
          })),
        ],
      })
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ busy: false })
    }
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ message: e.detail.value })
  },
  async send() {
    const content = this.data.message.trim()
    if (!content || this.data.busy) return
    this.setData({ busy: true })
    try {
      await request('feedback', { content })
      this.setData({ message: '' })
      this.back()
      toast('感谢您的反馈')
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ busy: false })
    }
  },
  async logout() {
    const answer = await wx.showModal({ title: '退出登录', content: '下次打开时需要重新登录。' })
    if (!answer.confirm) return
    try {
      const s = await signIn()
      if (s.driverOrder || s.passengerOrder) return toast('请先完成当前订单')
      if (s.driver?.online) await request('duty', { online: false })
      forget()
      wx.reLaunch({ url: '/pages/entry/index' })
    } catch (e) {
      toast(message(e))
    }
  },
  async deleteAccount() {
    const first = await wx.showModal({
      title: '注销账号',
      content:
        '注销后将删除您的手机号绑定、司机资料和反馈记录，且无法恢复。历史行程只保留不含个人信息的记录。',
      confirmText: '继续注销',
      confirmColor: '#c4342b',
    })
    if (!first.confirm) return
    const second = await wx.showModal({
      title: '确认注销？',
      content: '此操作不可撤销。',
      confirmText: '确认注销',
      confirmColor: '#c4342b',
    })
    if (!second.confirm) return
    try {
      await request('deleteAccount', {})
      forget()
      wx.reLaunch({ url: '/pages/entry/index' })
      toast('账号已注销')
    } catch (e) {
      toast(message(e))
    }
  },
  reset() {
    wx.showModal({
      title: '重置演示数据？',
      content: '清除本机的模拟行程、反馈和登录状态。',
      confirmText: '重置',
      success: ({ confirm }) => {
        if (confirm) {
          simulator?.reset()
          wx.reLaunch({ url: '/pages/entry/index' })
        }
      },
    })
  },
})
