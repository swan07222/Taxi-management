import { RideController } from './controller'
import { simulator, toast } from '../../services/api'
import { choose, emergency } from '../../services/location'
import { reasons } from '../../services/dispatch'
import { driverSteps } from '../../services/guide'

type Tap = WechatMiniprogram.TouchEvent
type PrivacyReply = (answer: { event: 'agree' | 'disagree'; buttonId?: string }) => void
let consent: PrivacyReply | undefined
let ride: RideController
Page({
  data: {
    ready: false,
    privacy: false,
    error: '',
    signedOut: false,
    navTop: 26,
    navHeight: 34,
    navRight: 100,
    demo: !!simulator,
    role: 'passenger',
    sheet: '',
    choices: [] as string[],
    note: '',
    busy: false,
    connection: '',
    phone: '',
    steps: driverSteps,
  },
  onLoad() {
    const rect = wx.getMenuButtonBoundingClientRect()
    // Keep header buttons clear of the WeChat capsule on the right.
    this.setData({
      navTop: rect.top || 28,
      navHeight: rect.height || 34,
      navRight: rect.width ? rect.width + 16 : 100,
    })
    ride = new RideController({ render: (data) => this.setData(data) })
    if (!simulator)
      wx.onNeedPrivacyAuthorization((resolve) => {
        consent = resolve as unknown as PrivacyReply
        this.setData({ privacy: true })
      })
  },
  onShow() {
    void ride.show()
  },
  onHide() {
    ride.leave()
  },
  onUnload() {
    ride.close()
  },
  toggleSound() {
    ride.toggleSound()
  },
  silence() {
    ride.silence()
  },
  dismiss() {
    ride.dismiss()
  },
  finishGuide() {
    ride.finishGuide()
  },
  retry() {
    wx.removeStorageSync('signedOut')
    void ride.show()
  },
  agree() {
    consent?.({ event: 'agree', buttonId: 'consent' })
    this.setData({ privacy: false })
  },
  decline() {
    consent?.({ event: 'disagree' })
    this.setData({ privacy: false, ready: false, error: '使用叫车服务前需要同意隐私保护指引' })
  },
  guide() {
    wx.openPrivacyContract({})
  },
  verify(e: WechatMiniprogram.CustomEvent<{ code?: string }>) {
    if (!e.detail.code) {
      toast('请授权手机号以便联系')
      return
    }
    void ride.run(() => ride.show(e.detail.code))
  },
  switchRole() {
    void ride.run(() => ride.switchRole())
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index?role=' + ride.role })
  },
  async choose(e: Tap) {
    const kind = e.currentTarget.dataset.kind
    if (!simulator) {
      try {
        ride.setPlace(kind, await choose())
      } catch {
        toast('未选择地点')
      }
      return
    }
    const choices = simulator.places.map((p) => p.name)
    if (kind === 'destination') choices.push('不填目的地')
    this.setData({ sheet: kind, choices, note: '' })
  },
  clearDestination() {
    ride.setPlace('destination', null)
  },
  pick(e: Tap) {
    const i = Number(e.currentTarget.dataset.i),
      kind = this.data.sheet
    if (kind === 'cancel') void ride.run(() => ride.cancel(reasons[i]))
    else if (simulator) ride.setPlace(kind, simulator.places[i] || null)
    this.close()
  },
  locate() {
    void ride.locate()
  },
  close() {
    this.setData({ sheet: '' })
  },
  noop() {},
  home() {
    ride.home()
  },
  primary() {
    if (ride.role === 'driver' && !ride.order && !ride.online && !wx.getStorageSync('duty-notice')) {
      wx.showModal({
        title: '开始接单前请注意',
        content: '接单期间请保持本页面打开，切走或锁屏将收不到新单。屏幕会保持常亮，请给手机连接充电。',
        confirmText: '我知道了',
        showCancel: false,
        success: () => {
          wx.setStorageSync('duty-notice', true)
          void ride.run(() => ride.primary())
        },
      })
      return
    }
    void ride.run(() => ride.primary())
  },
  grab(e: Tap) {
    void ride.run(() => ride.accept(e.currentTarget.dataset.id))
  },
  cancel() {
    if (ride.role === 'driver') {
      this.setData({ sheet: 'cancel', choices: reasons, note: '请选择取消原因' })
      return
    }
    wx.showModal({
      title: '确定取消叫车吗？',
      content: '取消后需要重新叫车。',
      confirmText: '取消叫车',
      cancelText: '继续等待',
      success: ({ confirm }) => {
        if (confirm) void ride.run(() => ride.cancel())
      },
    })
  },
  contact(e: Tap) {
    const kind = e.currentTarget.dataset.kind
    if (kind === 'sos') {
      void emergency()
      return
    }
    const order = ride.order
    if (!order) return
    if (simulator) {
      wx.showModal({ title: '演示模式', content: '不会拨号或启动导航。', showCancel: false })
      return
    }
    if (kind === 'nav') wx.openLocation({ ...order.pickup, address: order.pickup.name, scale: 18 })
    else if (this.data.phone) wx.makePhoneCall({ phoneNumber: this.data.phone })
  },
})
