import { config } from '../../config'
import { simulator, subscribe, request, toast, message } from '../../services/api'
import { isDark, pageStyle, syncTheme, themePreference } from '../../services/display'
import { DriverController } from './controller'
import { cancelHint } from './rules'
import { changes } from '../../services/task'
import { reasons, redispatchReasons } from '../../shared/domain/dispatch'
import { declineReasons } from '../../shared/domain/quality'
import { adjustmentInput, extraReasons, maxExtraTotal, yuan, type Fare } from '../../shared/domain/fare'

import { emergency, navigate, type SosDecision } from '../../services/device'

type Tap = WechatMiniprogram.CustomEvent<{ id?: string; index?: number }>
let duty: DriverController
let nightTimer: number | undefined
// False once the page is unloaded, so late replies do not write to a closed page.
let alive = false
// The job map's camera: what was last framed, and when the driver last moved the trip map by hand.
const framePad = { top: 110, side: 56, aboveCard: 36 },
  panHold = 15000
let framed = '',
  pannedAt = 0
type MapExtras = WechatMiniprogram.MapContext & {
  setCenterOffset?: (o: { offset: number[]; success?: () => void; fail?: () => void }) => void
}
type Theme = 'dark' | 'light'
const dutyPhases = ['offline', 'listening', 'paused']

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
      error = reason + '请输入 ¥0.01 至 ¥' + yuan(maxExtraTotal) + '，最多两位小数'
      break
    }
    extras.push({ reason, amount })
    added += amount
  }
  if (prior + added > maxExtraTotal) error = '附加费合计不能超过 ¥' + yuan(maxExtraTotal) + '，请修改金额'
  const estimate = fare && !error ? yuan(fare.total + added) : ''
  return { extras, added: yuan(added), estimate, error, remaining: yuan(Math.max(0, maxExtraTotal - prior)) }
}
Page({
  data: {
    ready: false,
    sosOpen: false,
    error: '',
    busy: false,
    // A one-time call alert only works while location keeps reporting with the page closed.
    alertsEnabled: !!config.driverTemplateId && !simulator && !!config.background,
    phase: 'offline',
    sheet: false,
    reasons,
    cancelHint: cancelHint(reasons, redispatchReasons),
    declineSheet: false,
    declineReasons,
    declining: '',
    finishing: false,
    draftOrder: '',
    review: reviewExtras({}),
    extraReasons,
    extras: {} as Record<string, string>,
    font: pageStyle(),
    dark: isDark(),
    // The journey tests read this so they never book against a real backend.
    localPreview: !!simulator,
    theme: (isDark() ? 'dark' : 'light') as Theme,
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
    papersExpired: false,
    locationDenied: false,
    gpsWaiting: true,
  },
  onLoad() {
    alive = true
    duty = new DriverController({
      render: (data) => {
        if (!alive) return
        if (data.phase === 'listening' || data.phase === 'offline') data.sheet = false
        // A receipt belongs to the trip just finished: a new booking replaces it.
        if (typeof data.phase === 'string' && !dutyPhases.includes(data.phase) && this.data.showReceipt) {
          data.showReceipt = false
          data.summary = null
        }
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
          // A reload or a lost connection empties the list without ending the assignment.
          if (!duty.offersCleared) toast('指派已结束，请查看最新订单')
        }
        const options = duty.session?.options
        if (data.phase) {
          const cancelReasons = options?.cancelReasons ?? reasons
          Object.assign(data, {
            reasons: cancelReasons,
            cancelHint: cancelHint(cancelReasons, redispatchReasons),
            declineReasons: options?.declineReasons ?? declineReasons,
            extraReasons: options?.extraReasons ?? extraReasons,
          })
        }
        const diff = changes(this.data, data)
        if (!Object.keys(diff).length) return
        const camera = ['phase', 'tripMap', 'pickupPoint', 'pickupBounds', 'sheet', 'finishing', 'sosOpen']
        // A map that was hidden and shown again is a new map: frame it afresh.
        if (['phase', 'sheet', 'sosOpen', 'finishing'].some((k) => k in diff)) framed = ''
        this.setData(diff, () => camera.some((k) => k in diff) && this.frameJob())
      },
      leave: (url) => wx.reLaunch({ url }),
    })
  },
  onResize() {
    framed = ''
    this.frameJob()
  },
  // The trip and pickup maps run under the card: fit the markers into the part above it, or put a
  // lone marker at the centre of that part.
  frameJob() {
    const { phase, tripMap, pickupPoint, pickupBounds } = this.data as unknown as {
      phase: string
      tripMap: { points: { latitude: number; longitude: number }[] } | null
      pickupPoint: unknown
      pickupBounds: { latitude: number; longitude: number }[]
    }
    if (!alive || dutyPhases.includes(phase)) return
    const riding = phase === 'riding'
    if (riding ? !tripMap : !pickupPoint) return
    const id = riding ? 'trip-map' : 'pickup-map'
    const points = (riding ? tripMap?.points : pickupBounds) || []
    wx.createSelectorQuery()
      .in(this)
      .select('.work-area')
      .boundingClientRect()
      .select('.job')
      .boundingClientRect()
      .exec((res: (WechatMiniprogram.BoundingClientRectCallbackResult | null)[]) => {
        const [area, card] = res
        if (!alive || !area || !card || !area.height) return
        const covered = Math.max(0, area.bottom - card.top)
        if (riding && Date.now() - pannedAt < panHold) return
        const map = wx.createMapContext(id, this) as MapExtras
        if (points.length > 1) {
          // Unchanged markers keep the camera where it is.
          const key = id + JSON.stringify(points) + covered
          if (key === framed) return
          framed = key
          map.includePoints({
            points,
            padding: [framePad.top, framePad.side, Math.round(covered + framePad.aboveCard), framePad.side],
          })
          return
        }
        const share = Math.min(0.5, Math.max(0.25, (area.height - covered) / 2 / area.height))
        map.setCenterOffset?.({ offset: [0.5, share] })
      })
  },
  jobRegion(e: { type: string; causedBy?: string; detail?: { type?: string; causedBy?: string } }) {
    const kind = e.detail?.type || e.type
    const cause = e.detail?.causedBy || e.causedBy
    if (kind === 'begin' && (!cause || ['gesture', 'drag', 'scale'].includes(cause))) pannedAt = Date.now()
  },
  onShow() {
    clearInterval(nightTimer)
    const apply = () => {
      const dark = syncTheme(this)
      if (this.data.theme !== (dark ? 'dark' : 'light')) this.setData({ theme: dark ? 'dark' : 'light' })
    }
    apply()
    // The clock decides unless the driver picked a side, so check again while the page stays open.
    if (themePreference() === 'auto') nightTimer = setInterval(apply, 60000) as unknown as number
    void duty.show()
  },
  onHide() {
    if (this.data.sosOpen) this.setData({ sosOpen: false })
    clearInterval(nightTimer)
    duty.leave()
  },
  onUnload() {
    alive = false
    clearInterval(nightTimer)
    duty.close()
  },
  // Any tap on the page: the alert player must be created inside a gesture on iOS.
  unlock() {
    duty.prepareAudio()
  },
  retry() {
    void duty.show()
  },
  // The location card's own retry: start the shift again when offline, otherwise reload.
  relocate() {
    if (duty.online) void duty.show()
    else this.toggleDuty()
  },
  subscribeCall() {
    const current = duty
    // One prompt at a time; wx.requestSubscribeMessage still runs inside this tap.
    void current.actions.run(async () => {
      if (!(await subscribe(config.driverTemplateId))) return toast('未订阅，保持本页打开可听单')
      if (current !== duty || !current.online) return
      try {
        await request('driverAlert', {})
        current.alertUntil = Date.now() + 3600000
        toast('已订阅一次，定位有效时一小时内提醒')
      } catch (e) {
        toast(message(e))
      }
    }, current.failed)
  },
  toggleDuty() {
    const current = duty
    void current.actions.run(async () => {
      // Ending the shift is one tap away from the call list, so ask first.
      if (current.online) {
        const answer = await wx.showModal({
          title: '确认收车？',
          content: '收车后将不再收到叫车，可随时重新开始接单。',
          confirmText: '收车',
          cancelText: '取消',
        })
        if (!answer.confirm || current !== duty || !current.online) return
      }
      await current.duty()
      if (current.online) current.finishGuide()
    }, current.failed)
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
          '确认乘客已到达目的地？本次附加费 ¥' +
          review.added +
          '。' +
          (review.estimate ? '预计合计 ¥' + review.estimate + '。' : '') +
          '最终车费按实际里程和时长结算。',
        confirmText: '结束行程',
      })
      if (!res.confirm || current !== duty || current.order?.id !== id || current.phase !== 'riding') return
      await current.advance('complete', review.extras)
      if (alive) this.setData({ finishing: false, draftOrder: '', extras: {}, review: reviewExtras({}) })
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
  jobs() {
    wx.navigateTo({ url: '/pages/account/index?page=jobs' })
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
