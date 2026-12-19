import { request, simulator, toast, message } from '../../services/api'
import { config } from '../../config'
import { labels } from '../../services/dispatch'
import { driverSteps } from '../../services/guide'
const sections: Record<string, string> = {
  guide: '使用说明',
  history: '我的行程',
  feedback: '意见反馈',
  service: '服务协议',
  privacy: '隐私政策',
}
Page({
  data: {
    ready: false,
    demo: !!simulator,
    driver: false,
    name: '',
    sub: '',
    count: 0,
    page: '',
    message: '',
    more: false,
    busy: false,
    version: wx.getAccountInfoSync().miniProgram.version || '开发版',
    agreement: config.agreement || '服务协议待运营方确认，当前仅供内部测试。',
    steps: driverSteps,
    items: [] as { id: string; name: string; label: string; time: string; end: string }[],
  },
  async onLoad({ role }) {
    try {
      const s = await request('login', {})
      const d = role === 'driver' ? s.driver : null
      this.setData({
        ready: true,
        driver: !!d,
        name: d?.name || '乘客',
        sub: d?.plate || s.phone || '未验证手机号',
        count: d?.count || 0,
      })
    } catch (e) {
      toast(message(e))
      wx.navigateBack()
    }
  },
  open(e: WechatMiniprogram.TouchEvent) {
    const page = String(e.currentTarget.dataset.page || '')
    if (page === 'privacy' && !simulator) {
      wx.openPrivacyContract({})
      return
    }
    wx.setNavigationBarTitle({ title: sections[page] || '个人中心' })
    this.setData({ page })
    if (page === 'history') {
      this.setData({ items: [] })
      void this.history()
    }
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
      this.setData({ message: '', page: '' })
      wx.setNavigationBarTitle({ title: '个人中心' })
      toast(simulator ? '已保存至本机' : '感谢您的反馈')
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
      const s = await request('login', {})
      if (s.driverOrder || s.passengerOrder) {
        toast('请先完成当前订单')
        return
      }
      if (s.driver?.online) await request('duty', { online: false })
      wx.removeStorageSync('pickup-' + s.uid)
      wx.setStorageSync('signedOut', true)
      wx.reLaunch({ url: '/pages/index/index' })
    } catch (e) {
      toast(message(e))
    }
  },
  reset() {
    if (!simulator) return
    wx.showModal({
      title: '重置演示数据？',
      content: '清除本机的模拟行程和反馈，回到乘客首页。',
      confirmText: '重置',
      success: ({ confirm }) => {
        if (confirm) {
          simulator?.reset()
          wx.reLaunch({ url: '/pages/index/index' })
        }
      },
    })
  },
})
