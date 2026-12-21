import { config } from '../../config'
import { simulator, subscribe, request, toast, message } from '../../services/api'
import { driverTheme, paintChrome, typeScale } from '../../services/display'
import { DriverController } from './controller'
import { changes } from '../../services/task'
import { reasons } from '../../shared/domain/dispatch'
import { declineReasons } from '../../shared/domain/quality'
import { extraReasons, maxExtra } from '../../shared/domain/fare'

import { emergency, navigate } from '../../services/device'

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
    declineSheet: false,
    declineReasons,
    declining: '',
    finishing: false,
    extraReasons,
    extras: {} as Record<string, string>,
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
    papers: '',
  },
  onLoad() {
    duty = new DriverController({
      render: (data) => {
        if (data.phase === 'listening' || data.phase === 'offline') data.sheet = false
        if (data.phase && data.phase !== 'riding') data.finishing = false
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
  togglePause() {
    void duty.actions.run(() => duty.pause(), duty.failed)
  },
  grab(e: Tap) {
    const id = e.detail.id || ''
    void duty.actions.run(() => duty.accept(id), duty.failed)
  },
  arrive() {
    void duty.actions.run(() => duty.advance('arrive'), duty.failed)
  },
  board() {
    void duty.actions.run(() => duty.advance('board'), duty.failed)
  },
  // 结束行程: optional 附加费 (tolls, parking) with their reason, then a final check of the amount.
  openFinish() {
    this.setData({ finishing: true, extras: {} })
  },
  closeFinish() {
    this.setData({ finishing: false })
  },
  noop() {},
  extraInput(e: WechatMiniprogram.Input & { currentTarget: { dataset: { reason: string } } }) {
    this.setData({ ['extras.' + e.currentTarget.dataset.reason]: e.detail.value })
  },
  async finish() {
    const extras: { amount: number; reason: string }[] = []
    for (const [reason, text] of Object.entries(this.data.extras)) {
      if (!text) continue
      const amount = Math.round(Number(text) * 100)
      if (!Number.isFinite(amount) || amount <= 0 || amount > maxExtra)
        return toast(reason + '金额需在 0.01 至 ' + maxExtra / 100 + ' 元之间')
      extras.push({ amount, reason })
    }
    const added = extras.reduce((sum, x) => sum + x.amount, 0)
    const res = await wx.showModal({
      title: '结束行程',
      content:
        '确认乘客已到达目的地？' +
        (added
          ? '附加费 ' + (added / 100).toFixed(2) + ' 元会计入车费，乘客可在订单中看到明细。'
          : '车费按实际里程和时长计算。'),
      confirmText: '结束行程',
    })
    if (!res.confirm) return
    this.setData({ finishing: false })
    void duty.actions.run(() => duty.advance('complete', extras), duty.failed)
  },
  decline(e: Tap) {
    this.setData({ declineSheet: true, declining: e.detail.id || '' })
  },
  closeDecline() {
    this.setData({ declineSheet: false, declining: '' })
  },
  pickDecline(e: Tap) {
    const reason = declineReasons[e.detail.index ?? -1]
    const id = this.data.declining
    this.setData({ declineSheet: false, declining: '' })
    if (!reason || !id) return
    void duty.actions.run(() => duty.decline(id, reason), duty.failed)
  },
  reroute() {
    void duty.reroute()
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
    const o = duty.order
    if (!o) return
    const to = o.status === 'riding' ? o.destination : o.pickup
    if (!to) return toast('乘客未填写目的地，请按乘客指引行驶')
    // 设置里选择「小程序内路线」时只在本页画出路线，不打开地图应用。
    if (wx.getStorageSync('nav-mode') === 'inapp') return void duty.reroute()
    navigate(to)
  },
  callPassenger() {
    void duty.actions.run(() => duty.contact(), duty.failed)
  },
  help() {
    wx.navigateTo({ url: '/pages/help/index' })
  },
  center() {
    wx.navigateTo({ url: '/pages/center/index' })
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
    void emergency(() => duty.sos())
  },
  profile() {
    wx.navigateTo({ url: '/pages/profile/index' })
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
})
