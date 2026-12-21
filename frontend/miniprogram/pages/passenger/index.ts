import { now, simulator } from '../../services/api'
import { typeScale } from '../../services/display'
import { PassengerController } from './controller'
import { cancelNotice } from './view'
import { changes } from '../../services/task'
import { emergency, type SosChoice } from '../../services/device'
import { complaintCategories, ratingTags, maxRatingTags } from '../../shared/domain/quality'
import { passengerCancelReasons, passengerLateReason } from '../../shared/domain/dispatch'
import { toast } from '../../services/api'

const shareTitle = '我正在乘坐金达莱出行，点击查看行程'
// The map runs this far under the panel's rounded top, and always keeps this much in sight.
const overlap = 26,
  minMap = 120
// A drag on the panel handle longer than this opens or closes it; a shorter one is a tap.
const dragSwipe = 24
let ride: PassengerController
let dragFrom = 0
Page({
  // Strings the first render binds into components, so they never receive null before the first paint.
  data: {
    font: typeScale(),
    localPreview: !!simulator,
    ready: false,
    sosOpen: false,
    shareState: 'preparing',
    error: '',
    busy: false,
    connection: '',
    phase: 'idle',
    mapLat: 0,
    mapLng: 0,
    pickup: '',
    destination: '',
    note: '',
    // The note for the driver stays behind a link until the passenger asks for it.
    spots: [] as string[],
    noteOpen: false,
    noted: false,
    // The panel over the map: closed shows the stops and the call button, open adds the extras.
    sheetOpen: false,
    mapBottom: 0,
    ratingTags,
    complaintCategories,
    stars: 5,
    picked: [] as string[],
    comment: '',
    complaining: false,
    category: '',
    complaint: '',
  },
  onLoad() {
    ride = new PassengerController({
      render: (data) => {
        const diff = changes(this.data, data)
        if (!Object.keys(diff).length) return
        // The extras belong to booking; every other step starts with the panel closed.
        if (diff.phase && this.data.sheetOpen) diff.sheetOpen = false
        // The panel changes height as calling starts, which moves the middle of the map where the
        // pulse is drawn. Bring the pickup back under it once the new layout is on screen.
        this.setData(diff, () => this.fitMap(diff.phase === 'calling'))
      },
      leave: (url) => wx.reLaunch({ url }),
    })
  },
  onShow() {
    void ride.show()
  },
  onHide() {
    if (this.data.sosOpen) this.setData({ sosOpen: false })
    ride.hide()
  },
  onUnload() {
    ride.hide()
  },
  onResize() {
    this.fitMap(false)
  },
  // End the map just under the closed panel, so the pin in the map's centre is never hidden.
  // An open panel covers more of the map for a while; the map keeps its size underneath.
  fitMap(focus: boolean) {
    const done = () => focus && this.focusPickup()
    if (!this.data.ready || this.data.sheetOpen) return done()
    wx.createSelectorQuery()
      .in(this)
      .select('.stage')
      .boundingClientRect()
      .select('.sheet')
      .boundingClientRect()
      .exec((res: (WechatMiniprogram.BoundingClientRectCallbackResult | null)[]) => {
        const [stage, sheet] = res
        if (!stage || !sheet) return done()
        const bottom = Math.round(Math.max(0, Math.min(sheet.height - overlap, stage.height - minMap)))
        if (Math.abs(bottom - this.data.mapBottom) < 2) return done()
        this.setData({ mapBottom: bottom }, done)
      })
  },
  toggleSheet() {
    this.openSheet(!this.data.sheetOpen)
  },
  openSheet(open: boolean) {
    if (open === this.data.sheetOpen || this.data.phase !== 'idle') return
    this.setData({ sheetOpen: open }, () => this.fitMap(false))
  },
  sheetStart(e: WechatMiniprogram.TouchEvent) {
    dragFrom = e.touches[0]?.clientY ?? 0
  },
  sheetEnd(e: WechatMiniprogram.TouchEvent) {
    const moved = (e.changedTouches[0]?.clientY ?? dragFrom) - dragFrom
    if (moved < -dragSwipe) this.openSheet(true)
    else if (moved > dragSwipe) this.openSheet(false)
  },
  retry() {
    void ride.show()
  },
  // Only dragging selects a new pickup. Pinching can shift the map under the fixed pin.
  region(e: { type: string; causedBy?: string; detail?: { type?: string; causedBy?: string } }) {
    const kind = e.detail?.type || e.type
    const cause = e.detail?.causedBy || e.causedBy
    if (ride.actions.running || ride.phase !== 'idle') return
    if (cause && !['drag', 'gesture', 'scale'].includes(cause)) return
    if (kind === 'begin') {
      this.openSheet(false)
      return ride.beginGesture()
    }
    if (kind !== 'end' || (!cause && !ride.resolving)) return
    if (cause === 'scale') {
      ride.endGesture()
      return this.focusPickup()
    }
    return ride.endGesture(
      new Promise((resolve, reject) => {
        wx.createMapContext('map', this).getCenterLocation({ success: resolve, fail: reject })
      }),
    )
  },
  focusPickup() {
    const p = ride.order?.pickup || ride.pickup
    if (!p) return
    wx.createMapContext('map', this).moveToLocation({ latitude: p.latitude, longitude: p.longitude })
  },
  locate() {
    if (!ride.actions.running) void ride.locate()
  },
  choose(e: WechatMiniprogram.CustomEvent<{ kind: 'pickup' | 'destination' }>) {
    void ride.search(e.detail.kind)
  },
  clear() {
    if (!ride.actions.running) ride.clearDestination()
  },
  searchPickup() {
    void ride.search('pickup')
  },
  settings() {
    ride.openSettings()
  },
  pickRecent(e: WechatMiniprogram.TouchEvent) {
    if (ride.actions.running) return
    this.openSheet(false)
    ride.pickRecent(Number(e.currentTarget.dataset.index))
  },
  callTaxi() {
    if (!ride.resolving) void ride.actions.run(() => ride.call(), ride.failed)
  },
  again() {
    void ride.actions.run(() => ride.again(), ride.failed)
  },
  home() {
    this.setData({ noteOpen: false, note: '' })
    ride.home()
  },
  // 取消叫车: what it costs first, then why. Backing out of either step keeps the booking.
  async cancel() {
    const order = ride.order
    if (!order || !['calling', 'matched', 'arrived'].includes(ride.phase)) return
    const unchanged = () => ride.order?.id === order.id && ride.order.status === order.status
    const { confirm } = await wx.showModal({
      title: '确定取消叫车吗？',
      content: cancelNotice(ride.order, now()),
      confirmText: '取消叫车',
      confirmColor: '#b62e31',
      cancelText: '继续等待',
    })
    if (!confirm) return
    if (!unchanged()) return toast('订单状态已更新，请重新确认')
    const reasons = passengerCancelReasons.filter(
      (reason) => reason !== passengerLateReason || order.status === 'accepted',
    )
    const tapIndex = await wx.showActionSheet({ alertText: '请选择取消原因', itemList: reasons }).then(
      (res) => res.tapIndex,
      () => -1,
    )
    const reason = reasons[tapIndex]
    if (!reason) return
    if (!unchanged()) return toast('订单状态已更新，请重新确认')
    return ride.actions.run(() => ride.cancel(reason), ride.failed)
  },
  callDriver() {
    void ride.actions.run(() => ride.contact(), ride.failed)
  },
  sos() {
    if (this.data.noteOpen) wx.hideKeyboard?.()
    this.setData({ sosOpen: true })
  },
  decideSos(e: WechatMiniprogram.CustomEvent<{ choice: SosChoice | 'cancel' }>) {
    if (!this.data.sosOpen) return
    this.setData({ sosOpen: false })
    const current = ride
    if (e.detail.choice !== 'cancel') return emergency(() => current.sos(), e.detail.choice)
  },
  openNote() {
    this.setData({ noteOpen: true })
  },
  noteInput(e: WechatMiniprogram.Input) {
    ride.note = e.detail.value
    this.setData({ note: ride.note, noted: !!ride.note.trim() })
  },
  // A picked place moves the map; close the panel so the pin is in sight.
  pickSpot(e: WechatMiniprogram.TouchEvent) {
    if (ride.actions.running) return
    this.openSheet(false)
    ride.pickSpot(Number(e.currentTarget.dataset.index))
  },
  star(e: WechatMiniprogram.TouchEvent) {
    this.setData({ stars: Number(e.currentTarget.dataset.n) })
  },
  tag(e: WechatMiniprogram.TouchEvent) {
    const t = String(e.currentTarget.dataset.t)
    const picked = this.data.picked.includes(t)
      ? this.data.picked.filter((x) => x !== t)
      : [...this.data.picked, t]
    this.setData({ picked: picked.slice(0, maxRatingTags) })
  },
  commentInput(e: WechatMiniprogram.Input) {
    this.setData({ comment: e.detail.value })
  },
  rate() {
    const { stars, picked, comment } = this.data
    void ride.actions.run(() => ride.rate(stars, picked, comment.trim()), ride.failed)
  },
  openComplaint() {
    this.setData({ complaining: true, category: '', complaint: '' })
  },
  noop() {},
  closeComplaint() {
    this.setData({ complaining: false })
  },
  pickCategory(e: WechatMiniprogram.TouchEvent) {
    this.setData({ category: String(e.currentTarget.dataset.c) })
  },
  complaintInput(e: WechatMiniprogram.Input) {
    this.setData({ complaint: e.detail.value })
  },
  complain() {
    const { category, complaint } = this.data
    if (!category) return toast('请选择投诉类型')
    if (complaint.trim().length < 5) return toast('请描述具体情况（至少 5 个字）')
    void ride.actions.run(async () => {
      await ride.complain(category, complaint.trim())
      this.setData({ complaining: false })
    }, ride.failed)
  },
  retryShare() {
    void ride.share()
  },
  onShareAppMessage(): WechatMiniprogram.Page.ICustomShareContent {
    const token = ride.currentShareToken
    if (!token) return { title: '金达莱出行', path: '/pages/entry/index' }
    return { title: shareTitle, path: '/pages/share/index?token=' + encodeURIComponent(token) }
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
})
