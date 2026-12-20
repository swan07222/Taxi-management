import { config } from '../../config'
import { simulator, subscribe, request, toast, message } from '../../services/api'
import { driverTheme, paintChrome, typeScale } from '../../services/display'
import { DriverController } from './controller'
import { changes } from '../../services/task'
import { reasons } from '../../services/dispatch'

import { call, emergency, navigate } from '../../services/device'

type Tap = WechatMiniprogram.CustomEvent<{ id?: string; index?: number }>
let duty: DriverController
let nightTimer: number | undefined
type Theme = 'dark' | 'light'
Page({
  data: {
    ready: false,
    error: '',
    busy: false,
    alertsEnabled: !!config.driverTemplateId && !simulator,
    phase: 'offline',
    sheet: false,
    reasons,
    font: typeScale(),
    // The journey tests read this so they never book against a real backend.
    localPreview: !!simulator,
    theme: 'light' as Theme,
    // Bound into status-strip before the first paint.
    tone: 'idle',
    text: '',
    meta: '',
    today: 0,
    focusMap: null,
    note: '',
  },
  onLoad() {
    duty = new DriverController({
      render: (data) => {
        if (data.phase === 'listening' || data.phase === 'offline') data.sheet = false
        const diff = changes(this.data, data)
        if (Object.keys(diff).length) this.setData(diff)
      },
      leave: (url) => wx.reLaunch({ url }),
    })
  },
  onShow() {
    clearInterval(nightTimer)
    const preference = wx.getStorageSync('driver-theme')
    const apply = () => {
      const theme = driverTheme(preference)
      this.setData({ theme })
      paintChrome(theme === 'dark')
    }
    apply()
    if (preference === 'auto') nightTimer = setInterval(apply, 60000) as unknown as number
    void duty.show()
  },
  onHide() {
    clearInterval(nightTimer)
    duty.leave()
  },
  onUnload() {
    clearInterval(nightTimer)
    duty.close()
  },
  retry() {
    void duty.show()
  },
  async subscribeCall() {
    const current = duty
    if (!(await subscribe(config.driverTemplateId))) return toast('未订阅，保持本页打开可听单')
    if (current !== duty || !current.online) return
    try {
      await request('driverAlert', {})
      current.alertUntil = Date.now() + 3600000
      toast('已订阅一次，定位有效时一小时内提醒')
    } catch (e) {
      toast(message(e))
    }
  },
  toggleDuty() {
    void duty.actions.run(async () => {
      await duty.duty()
      if (duty.online) duty.finishGuide()
    }, duty.failed)
  },
  grab(e: Tap) {
    const id = e.detail.id || ''
    void duty.actions.run(() => duty.accept(id), duty.failed)
  },
  arrive() {
    void duty.actions.run(() => duty.advance('arrive'), duty.failed)
  },
  board() {
    void duty.actions.run(() => duty.advance('complete'), duty.failed)
  },
  openCancel() {
    this.setData({ sheet: true })
  },
  closeSheet() {
    this.setData({ sheet: false })
  },
  pickReason(e: Tap) {
    this.setData({ sheet: false })
    const reason = reasons[e.detail.index ?? -1]
    if (!reason) return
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
  settings() {
    duty.openSettings()
  },
  guide() {
    wx.navigateTo({ url: '/pages/account/index?page=guide' })
  },
  sos() {
    void emergency()
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
})
