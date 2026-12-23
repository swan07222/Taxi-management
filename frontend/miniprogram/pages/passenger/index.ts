import { now, simulator } from '../../services/api'
import { isDark, pageStyle, paintChrome, syncTheme } from '../../services/display'
import { PassengerController } from './controller'
import { cancelNotice } from './view'
import { openedRole } from '../../services/session'
import { changes } from '../../services/task'
import { emergency, type SosDecision } from '../../services/device'
import { complaintCategories, ratingTags, maxRatingTags, tagsFor } from '../../shared/domain/quality'
import { passengerCancelReasons, passengerLateReason } from '../../shared/domain/dispatch'
import { request, toast, message } from '../../services/api'

const shareTitle = '我正在乘坐金达莱出行，点击查看行程'
// The map fills the whole screen under the panels. Its working centre (where the pin sits and
// what getCenterLocation reads) moves up into the uncovered part. WeChat allows 0.25 to 0.75.
const minCenter = 0.25,
  maxCenter = 0.5,
  // Room kept around both trip markers, above the floating bar and beside the screen edges.
  framePad = { top: 110, side: 56, aboveSheet: 36 },
  // A passenger who pans the trip map keeps their view this long before it re-frames.
  panHold = 15000
const elderKey = 'elder-mode'
function readElder() {
  try {
    return wx.getStorageSync(elderKey) === true
  } catch {
    return false
  }
}
// The switch sits just under the floating bar, whose row lines up with the WeChat capsule.
function modeTop() {
  const rect = wx.getMenuButtonBoundingClientRect?.()
  const bar = rect?.top ? Math.max(0, rect.top + (rect.height - 44) / 2) : 26
  return Math.round(bar + 48)
}
let ride: PassengerController
let pannedAt = 0,
  framed = '',
  // The centre offset the booking map really has. A new map element starts at the true centre, 50.
  mapCenterY = 50
Page({
  // Strings the first render binds into components, so they never receive null before the first paint.
  data: {
    font: pageStyle(),
    dark: isDark(),
    localPreview: !!simulator,
    // 助老模式: a larger, one-button booking screen. Kept on this phone, like the other display choices.
    elder: readElder(),
    // 客服电话 offered in 助老模式; empty until it has been read.
    // The driver just blocked from this screen, so it can be undone.
    undoId: '',
    modeTop: modeTop(),
    ready: false,
    sosOpen: false,
    shareState: 'preparing',
    error: '',
    busy: false,
    connection: '',
    phase: 'idle',
    mapLat: 0,
    locationOff: false,
    mapLng: 0,
    pickup: '',
    destination: '',
    note: '',
    // The note for the driver stays behind a link until the passenger asks for it.
    spots: [] as string[],
    noteOpen: false,
    // One-shot keyboard focus: true only right after 给司机捎句话 is tapped.
    noteFocus: false,
    noted: false,
    lookupFailed: false,
    sentNote: '',
    // The panel over the map: closed shows the stops and the call button, open adds the extras.
    sheetOpen: false,
    // Pin position as a share of the map height; matches the map's centre offset.
    centerY: 50,
    mapScale: 16,
    points: [] as { latitude: number; longitude: number }[],
    ratingTags,
    complaintCategories,
    // Unrated until a star is tapped; the tags that fit then appear.
    stars: 0,
    tagChoices: [] as string[],
    picked: [] as string[],
    comment: '',
    complaining: false,
    category: '',
    complaint: '',
  },
  onLoad() {
    mapCenterY = 50
    ride = new PassengerController({
      render: (data) => {
        const diff = changes(this.data, data)
        if (!Object.keys(diff).length) return
        // The extras belong to booking; every other step starts with the panel closed.
        if (diff.phase && this.data.sheetOpen) diff.sheetOpen = false
        if (diff.phase) {
          diff.noteFocus = false
          framed = ''
        }
        // The splash and the trip map take the booking map away; the next one starts afresh.
        if (diff.ready === false || (Array.isArray(diff.points) && diff.points.length)) mapCenterY = 50
        // Recenter on the booked pickup when the waiting screen replaces the picker, and after it.
        const focus = diff.phase === 'calling' || diff.phase === 'closed'
        this.setData(diff, () => this.fitMap(focus, 'points' in diff))
        if (['ready', 'phase', 'mapLat', 'locationOff'].some((key) => key in diff)) this.paintBar()
      },
      leave: (url) => wx.reLaunch({ url }),
      center: (p) =>
        wx.createMapContext('map', this).moveToLocation({ latitude: p.latitude, longitude: p.longitude }),
    })
  },
  onShow() {
    openedRole('passenger')
    syncTheme(this)
    if (readElder() !== this.data.elder) this.setData({ elder: readElder() })
    this.paintBar()
    void ride.show()
  },
  // The map and the yellow 助老模式 header are light even at night; the other screens are not.
  paintBar() {
    const { ready, phase, mapLat, elder, locationOff } = this.data
    const header = elder && phase === 'idle' && !locationOff
    paintChrome(isDark(), ready && phase !== 'calling' && phase !== 'done' && (!!mapLat || header))
  },
  onHide() {
    if (this.data.undoId) this.setData({ undoId: '' })
    if (this.data.sosOpen) this.setData({ sosOpen: false })
    ride.hide()
  },
  onUnload() {
    ride.hide()
  },
  onResize() {
    framed = ''
    this.fitMap(false, true)
  },
  // The map always fills the screen. In booking, move the map's centre (and the pin with it)
  // to the middle of the part the panel leaves uncovered. On the trip map, frame the pickup,
  // the taxi and the passenger inside that same uncovered part. While calling, the pickup sits
  // in the middle of the radar.
  fitMap(focus: boolean, reframe = false) {
    const done = () => focus && this.focusPickup()
    if (!this.data.ready || this.data.sheetOpen) return done()
    const calling = this.data.phase === 'calling'
    wx.createSelectorQuery()
      .in(this)
      .select('.stage')
      .boundingClientRect()
      .select(calling ? '.search-radar' : '.sheet')
      .boundingClientRect()
      .exec((res: (WechatMiniprogram.BoundingClientRectCallbackResult | null)[]) => {
        const [stage, sheet] = res
        if (!stage || !sheet || !stage.height) return done()
        const visible = Math.max(0, sheet.top - stage.top)
        if (!calling && this.data.points.length) {
          if (reframe) this.frameTrip(stage.height - visible)
          return done()
        }
        const share = calling
          ? Math.min(1 - minCenter, Math.max(minCenter, (visible + sheet.height / 2) / stage.height))
          : Math.min(maxCenter, Math.max(minCenter, visible / 2 / stage.height))
        const centerY = Math.round(share * 1000) / 10
        const settled = (y: number) => Math.abs(centerY - y) < 0.5
        if (settled(this.data.centerY) && settled(mapCenterY)) return done()
        const apply = () => {
          mapCenterY = centerY
          this.setData({ centerY }, done)
        }
        const map = wx.createMapContext('map', this) as WechatMiniprogram.MapContext & {
          setCenterOffset?: (o: { offset: number[]; success?: () => void; fail?: () => void }) => void
        }
        // Older clients without setCenterOffset keep the pin at the true centre.
        if (!map.setCenterOffset) return done()
        map.setCenterOffset({ offset: [0.5, share], success: apply, fail: done })
      })
  },
  // Fit the trip markers above the panel. Skipped while the passenger is looking around.
  frameTrip(covered: number) {
    const points = this.data.points
    const key = JSON.stringify(points) + covered
    if (!points.length || key === framed || Date.now() - pannedAt < panHold) return
    framed = key
    wx.createMapContext('trip-map', this).includePoints({
      points,
      padding: [framePad.top, framePad.side, Math.round(covered + framePad.aboveSheet), framePad.side],
    })
  },
  tripRegion(e: { type: string; causedBy?: string; detail?: { type?: string; causedBy?: string } }) {
    const kind = e.detail?.type || e.type
    const cause = e.detail?.causedBy || e.causedBy
    if (kind === 'begin' && (!cause || ['gesture', 'drag', 'scale'].includes(cause))) pannedAt = Date.now()
  },
  setMode(e: WechatMiniprogram.TouchEvent) {
    const elder = e.currentTarget.dataset.mode === 'elder'
    if (elder === this.data.elder) return
    try {
      wx.setStorageSync(elderKey, elder)
    } catch {
      // The choice then lasts until the page closes.
    }
    this.setData({ elder, sheetOpen: false, noteFocus: false }, () => this.fitMap(false, true))
    this.paintBar()
  },
  usePin() {
    ride.usePin()
  },
  retryLookup() {
    void ride.retryLookup()
  },
  toggleSheet() {
    this.openSheet(!this.data.sheetOpen)
  },
  openSheet(open: boolean) {
    if (open === this.data.sheetOpen || this.data.phase !== 'idle') return
    this.setData({ sheetOpen: open, ...(open ? {} : { noteFocus: false }) }, () => this.fitMap(false))
  },
  retry() {
    void ride.show()
  },
  // Only dragging selects a new pickup. Pinching can shift the map under the fixed pin.
  region(e: {
    type: string
    causedBy?: string
    detail?: { type?: string; causedBy?: string; scale?: number }
  }) {
    const kind = e.detail?.type || e.type
    const cause = e.detail?.causedBy || e.causedBy
    if (cause && !['drag', 'gesture', 'scale'].includes(cause)) return
    if (ride.actions.running || ride.phase !== 'idle') {
      // Looking around after a trip leaves the map away from the coordinates bound to it.
      if (cause) ride.adrift = true
      return
    }
    if (kind === 'begin') {
      this.openSheet(false)
      return ride.beginGesture()
    }
    if (kind !== 'end' || (!cause && !ride.resolving)) return
    if (cause === 'scale') {
      // Keep the bound zoom in step with the map, so choosing a pickup can zoom back in.
      if (e.detail?.scale) this.setData({ mapScale: e.detail.scale })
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
    this.setData({ noteOpen: false, noteFocus: false, note: '' })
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
    this.setData({ sosOpen: true, noteFocus: false })
  },
  decideSos(e: WechatMiniprogram.CustomEvent<SosDecision>) {
    if (!this.data.sosOpen) return
    this.setData({ sosOpen: false })
    const current = ride
    if (e.detail.choice !== 'cancel') return emergency(() => current.sos(e.detail.location), e.detail.choice)
  },
  openNote() {
    this.setData({ noteOpen: true, noteFocus: true })
  },
  noteBlur() {
    if (this.data.noteFocus) this.setData({ noteFocus: false })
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
    const stars = Number(e.currentTarget.dataset.n)
    const tagChoices = tagsFor(stars, this.data.ratingTags)
    this.setData({ stars, tagChoices, picked: this.data.picked.filter((t) => tagChoices.includes(t)) })
  },
  tag(e: WechatMiniprogram.TouchEvent) {
    const t = String(e.currentTarget.dataset.t)
    if (this.data.picked.includes(t)) return this.setData({ picked: this.data.picked.filter((x) => x !== t) })
    if (this.data.picked.length >= maxRatingTags) return toast('最多选 ' + maxRatingTags + ' 个标签')
    this.setData({ picked: [...this.data.picked, t] })
  },
  commentInput(e: WechatMiniprogram.Input) {
    this.setData({ comment: e.detail.value })
  },
  rate() {
    const { stars, picked, comment } = this.data
    if (!stars) return toast('请先点星星打分')
    void ride.actions.run(() => ride.rate(stars, picked, comment.trim()), ride.failed)
  },
  openComplaint() {
    this.setData({ complaining: true, category: '', complaint: '' })
  },
  noop() {},
  // Tapping outside the sheet must not silently throw away what was typed.
  async closeComplaint() {
    if (this.data.busy) return
    if (this.data.complaint.trim()) {
      const { confirm } = await wx.showModal({
        title: '放弃投诉？',
        content: '已填写的内容不会保存。',
        confirmText: '放弃',
        cancelText: '继续填写',
      })
      if (!confirm) return
    }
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
    void ride.actions.run(() => ride.complain(category, complaint.trim()), ride.failed)
  },
  // 拉黑司机 after a trip: the driver never gets this passenger's calls again.
  async blockDriver() {
    const id = ride.order?.id
    if (!id || this.data.busy) return
    const { confirm } = await wx.showModal({
      title: '拉黑这位司机？',
      content: '拉黑后，平台不会再把您的订单派给该司机。可在「我的 · 黑名单」中移出。',
      confirmText: '拉黑',
      confirmColor: '#c4342b',
    })
    if (!confirm) return
    try {
      const { driverId } = await request('blockDriver', { id })
      this.setData({ undoId: driverId })
    } catch (e) {
      toast(message(e))
    }
  },
  async undoBlock() {
    const driverId = this.data.undoId
    if (!driverId) return
    try {
      await request('unblockDriver', { driverId })
      this.setData({ undoId: '' })
      toast('已撤销拉黑')
    } catch (e) {
      toast(message(e))
    }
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
