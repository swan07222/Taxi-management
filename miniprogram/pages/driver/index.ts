import { DriverController } from './controller'
import { changes } from '../../services/task'
import { reasons } from '../../services/dispatch'
import { driverSteps } from '../../services/guide'
import { call, emergency, navigate } from '../../services/device'
import { switchRole } from '../../services/session'

type Tap = WechatMiniprogram.CustomEvent<{ id?: string; index?: number }>
let duty: DriverController
type Theme = 'dark' | 'light'
// Night driving defaults to dark; bright midday sun can wash a dark screen out, so drivers can switch.
function paintChrome(theme: Theme) {
  const dark = theme === 'dark'
  wx.setNavigationBarColor({ frontColor: dark ? '#ffffff' : '#000000', backgroundColor: dark ? '#0b100f' : '#f3f5f4' })
  wx.setBackgroundColor({ backgroundColor: dark ? '#0b100f' : '#f3f5f4' })
}
Page({
  data: {
    ready: false,
    error: '',
    busy: false,
    phase: 'offline',
    sheet: false,
    reasons,
    steps: driverSteps,
    theme: 'dark' as Theme,
    // Bound into status-strip before the first paint.
    tone: 'idle',
    text: '',
    meta: '',
    note: '',
  },
  onLoad() {
    const theme: Theme = wx.getStorageSync('driver-theme') === 'light' ? 'light' : 'dark'
    this.setData({ theme })
    paintChrome(theme)
    duty = new DriverController({
      render: (data) => {
        const diff = changes(this.data, data)
        if (Object.keys(diff).length) this.setData(diff)
      },
      leave: (url) => wx.reLaunch({ url }),
    })
  },
  onShow() {
    void duty.show()
  },
  onHide() {
    duty.leave()
  },
  onUnload() {
    duty.close()
  },
  retry() {
    void duty.show()
  },
  toggleDuty() {
    const start = () => void duty.actions.run(() => duty.duty(), duty.failed)
    if (duty.online || wx.getStorageSync('duty-notice')) return start()
    wx.showModal({
      title: '开始接单前请注意',
      content: '接单期间请保持本页面打开，切走或锁屏将收不到新单。屏幕会保持常亮，请给手机连接充电。',
      confirmText: '我知道了',
      showCancel: false,
      success: () => {
        wx.setStorageSync('duty-notice', true)
        start()
      },
    })
  },
  grab(e: Tap) {
    const id = e.detail.id || ''
    void duty.actions.run(() => duty.accept(id), duty.failed)
  },
  advance() {
    void duty.actions.run(() => duty.advance(), duty.failed)
  },
  openCancel() {
    this.setData({ sheet: true })
  },
  closeSheet() {
    this.setData({ sheet: false })
  },
  pickReason(e: Tap) {
    this.setData({ sheet: false })
    const reason = reasons[e.detail.index || 0]
    void duty.actions.run(() => duty.cancel(reason), duty.failed)
  },
  navigate() {
    if (duty.order) navigate(duty.order.pickup)
  },
  callPassenger() {
    call(duty.order?.phone || '')
  },
  silence() {
    duty.silence()
  },
  dismiss() {
    duty.dismiss()
  },
  toggleSound() {
    duty.toggleSound()
  },
  toggleTheme() {
    const theme: Theme = this.data.theme === 'dark' ? 'light' : 'dark'
    wx.setStorageSync('driver-theme', theme)
    this.setData({ theme })
    paintChrome(theme)
  },
  settings() {
    duty.openSettings()
  },
  finishGuide() {
    duty.finishGuide()
  },
  sos() {
    void emergency()
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
  ride() {
    switchRole('passenger')
  },
})
