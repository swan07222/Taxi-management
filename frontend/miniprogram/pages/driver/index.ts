import { config } from '../../config'
import { simulator, subscribe, request, toast, message } from '../../services/api'
import { driverTheme, paintChrome, typeScale } from '../../services/display'
import { DriverController } from './controller'
import { changes } from '../../services/task'
import { reasons } from '../../shared/domain/dispatch'
import { declineReasons } from '../../shared/domain/quality'
import { adjustmentInput, extraReasons, maxExtraTotal, yuan, type Fare } from '../../shared/domain/fare'

import { emergency, navigate, type SosDecision } from '../../services/device'

type Tap = WechatMiniprogram.CustomEvent<{ id?: string; index?: number }>
let duty: DriverController
let nightTimer: number | undefined
type Theme = 'dark' | 'light'

function reviewExtras(values: Record<string, string>, fare?: Fare) {
  const extras: { amount: number; reason: string }[] = []
  const prior = fare?.lines.reduce((n, line) => n + (line.kind === 'extra' ? line.amount : 0), 0) ?? 0
  let added = 0
  let error = ''
  for (const [reason, text] of Object.entries(values)) {
    if (!text) continue
    const amount = Math.round(Number(text) * 100)
    if (
      !/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(text) ||
      !adjustmentInput({ reason, amount }, 'driver', Date.now(), duty?.session?.options?.extraReasons)
    ) {
      error = reason + '请输入 0.01 至 ' + yuan(maxExtraTotal) + ' 元，最多两位小数'
      break
    }
    extras.push({ reason, amount })
    added += amount
  }
  if (prior + added > maxExtraTotal) error = '附加费合计不能超过 ' + yuan(maxExtraTotal) + ' 元，请修改金额'
  const estimate = fare && !error ? yuan(fare.total + added) : ''
  return { extras, added: yuan(added), estimate, error, remaining: yuan(Math.max(0, maxExtraTotal - prior)) }
}
Page({
  data: {
    ready: false,
    sosOpen: false,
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
    draftOrder: '',
    review: reviewExtras({}),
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
    lastId: '',
    showReceipt: false,
    summary: null,
    focusMap: null,
    note: '',
    papers: '',
  },
  onLoad() {
    duty = new DriverController({
      render: (data) => {
        if (data.phase === 'listening' || data.phase === 'offline') data.sheet = false
        if (data.phase) {
          const id = data.phase === 'riding' ? duty.order?.id || '' : ''
          if (id !== this.data.draftOrder) {
            data.draftOrder = id
            data.finishing = false
            data.extras = {}
          } else if (id) {
            const allowed = duty.session?.options?.extraReasons ?? extraReasons
            const drafts = Object.entries(this.data.extras)
            const extras = drafts.some(([reason]) => !allowed.includes(reason))
              ? Object.fromEntries(drafts.filter(([reason]) => allowed.includes(reason)))
              : this.data.extras
            if (extras !== this.data.extras) data.extras = extras
            if (this.data.finishing || extras !== this.data.extras)
              data.review = reviewExtras(extras, duty.order?.trip?.fare)
          }
        }
        if (
          this.data.declineSheet &&
          Array.isArray(data.offers) &&
          !data.offers.some((o) => o.id === this.data.declining && o.assigned)
        ) {
          data.declineSheet = false
          data.declining = ''
          toast('指派已结束，请查看最新订单')
        }
        const options = duty.session?.options
        if (data.phase)
          Object.assign(data, {
            reasons: options?.cancelReasons ?? reasons,
            declineReasons: options?.declineReasons ?? declineReasons,
            extraReasons: options?.extraReasons ?? extraReasons,
          })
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
    if (this.data.sosOpen) this.setData({ sosOpen: false })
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
    const current = duty,
      id = current.order?.id
    if (!id || current.phase !== 'waiting') return
    void current.actions.run(async () => {
      const result = await wx.showModal({
        title: '确认乘客已上车？',
        content: '确认后将开始计费，请先核对乘客。',
        confirmText: '开始计费',
        cancelText: '继续等待',
      })
      if (result.confirm && current === duty && current.order?.id === id && current.phase === 'waiting')
        await current.advance('board')
    }, current.failed)
  },
  recent() {
    if (this.data.lastId)
      wx.navigateTo({ url: '/pages/account/index?page=detail&id=' + encodeURIComponent(this.data.lastId) })
  },
  dismissReceipt() {
    this.setData({ showReceipt: false })
  },
  // 结束行程: optional 附加费 (tolls, parking) with their reason, then a final check of the amount.
  openFinish() {
    if (!duty.order || duty.phase !== 'riding' || duty.actions.running) return
    const extras = this.data.draftOrder === duty.order.id ? this.data.extras : {}
    this.setData({
      finishing: true,
      draftOrder: duty.order.id,
      extras,
      review: reviewExtras(extras, duty.order.trip?.fare),
    })
  },
  closeFinish() {
    if (!duty.actions.running) this.setData({ finishing: false })
  },
  noop() {},
  extraInput(e: WechatMiniprogram.Input & { currentTarget: { dataset: { reason: string } } }) {
    if (duty.actions.running) return
    const extras = { ...this.data.extras, [e.currentTarget.dataset.reason]: e.detail.value }
    this.setData({ extras, review: reviewExtras(extras, duty.order?.trip?.fare) })
  },
  async finish() {
    const current = duty
    const id = this.data.draftOrder
    if (!this.data.finishing || !this.data.ready || current.order?.id !== id || current.phase !== 'riding')
      return
    const review = reviewExtras(this.data.extras, current.order.trip?.fare)
    if (review.error) return this.setData({ review })
    await current.actions.run(async () => {
      const res = await wx.showModal({
        title: '结束行程',
        content:
          '确认乘客已到达目的地？本次附加费 ' +
          review.added +
          ' 元。' +
          (review.estimate ? '预计合计 ' + review.estimate + ' 元。' : '') +
          '最终车费按实际里程和时长结算。',
        confirmText: '结束行程',
      })
      if (!res.confirm || current !== duty || current.order?.id !== id || current.phase !== 'riding') return
      await current.advance('complete', review.extras)
      this.setData({ finishing: false, draftOrder: '', extras: {}, review: reviewExtras({}) })
    }, current.failed)
  },
  decline(e: Tap) {
    if (!duty.assigned(e.detail.id || '')) return toast('指派已结束')
    this.setData({ declineSheet: true, declining: e.detail.id || '' })
  },
  closeDecline() {
    this.setData({ declineSheet: false, declining: '' })
  },
  pickDecline(e: Tap) {
    const reason = this.data.declineReasons[e.detail.index ?? -1]
    const id = this.data.declining
    this.setData({ declineSheet: false, declining: '' })
    if (!reason || !id) return
    if (!duty.assigned(id)) return toast('指派已结束')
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
    const reason = this.data.reasons[e.detail.index ?? -1]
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
    if (this.data.finishing) wx.hideKeyboard?.()
    this.setData({ sosOpen: true })
  },
  decideSos(e: WechatMiniprogram.CustomEvent<SosDecision>) {
    if (!this.data.sosOpen) return
    this.setData({ sosOpen: false })
    const current = duty
    if (e.detail.choice !== 'cancel') return emergency(() => current.sos(e.detail.location), e.detail.choice)
  },
  profile() {
    wx.navigateTo({ url: '/pages/profile/index' })
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
})
