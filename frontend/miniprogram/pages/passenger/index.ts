import { now, simulator } from '../../services/api'
import { typeScale } from '../../services/display'
import { PassengerController } from './controller'
import { cancelNotice } from './view'
import { changes } from '../../services/task'
import { emergency } from '../../services/device'
import { complaintCategories, ratingTags, maxRatingTags } from '../../shared/domain/quality'
import { passengerCancelReasons } from '../../shared/domain/dispatch'
import { toast } from '../../services/api'

const shareTitle = '我正在乘坐金达莱出行，点击查看行程'
const sharePath = (token: string) => (token ? '/pages/share/index?token=' + token : '/pages/entry/index')
let ride: PassengerController
Page({
  // Strings the first render binds into components, so they never receive null before the first paint.
  data: {
    font: typeScale(),
    localPreview: !!simulator,
    ready: false,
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
    noteOpen: false,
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
        if (Object.keys(diff).length) this.setData(diff)
      },
      leave: (url) => wx.reLaunch({ url }),
    })
  },
  onShow() {
    void ride.show()
  },
  onHide() {
    ride.hide()
  },
  onUnload() {
    ride.hide()
  },
  retry() {
    void ride.show()
  },
  // Drag-to-set pickup: read the map centre when the user lets go.
  region(e: { type: string; causedBy?: string; detail?: { type?: string; causedBy?: string } }) {
    const kind = e.detail?.type || e.type
    const cause = e.detail?.causedBy || e.causedBy
    if (kind !== 'end' || (cause !== 'drag' && cause !== 'gesture')) return
    if (ride.actions.running || ride.phase !== 'idle') return
    const map = wx.createMapContext('map', this)
    map.getCenterLocation({
      success: (p) => void ride.moved(p),
      fail: () => wx.showToast({ title: '请重新选择上车点', icon: 'none' }),
    })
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
    if (!ride.actions.running) ride.pickRecent(Number(e.currentTarget.dataset.index))
  },
  callTaxi() {
    if (!ride.resolving) void ride.actions.run(() => ride.call(), ride.failed)
  },
  again() {
    void ride.actions.run(() => ride.again(), ride.failed)
  },
  home() {
    this.setData({ noteOpen: false })
    ride.home()
  },
  // 取消叫车: what it costs first, then why. Backing out of either step keeps the booking.
  async cancel() {
    const { confirm } = await wx.showModal({
      title: '确定取消叫车吗？',
      content: cancelNotice(ride.order, now()),
      confirmText: '取消叫车',
      cancelText: '继续等待',
    })
    if (!confirm) return
    const tapIndex = await wx
      .showActionSheet({ alertText: '请选择取消原因', itemList: passengerCancelReasons })
      .then(
        (res) => res.tapIndex,
        () => -1,
      )
    const reason = passengerCancelReasons[tapIndex]
    if (reason) void ride.actions.run(() => ride.cancel(reason), ride.failed)
  },
  callDriver() {
    void ride.actions.run(() => ride.contact(), ride.failed)
  },
  sos() {
    void emergency(() => ride.sos())
  },
  openNote() {
    this.setData({ noteOpen: true })
  },
  noteInput(e: WechatMiniprogram.Input) {
    ride.note = e.detail.value
  },
  pickSpot(e: WechatMiniprogram.TouchEvent) {
    if (!ride.actions.running) ride.pickSpot(Number(e.currentTarget.dataset.index))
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
  // 行程分享: a link family can open to follow the car until the trip ends.
  // WeChat needs the answer synchronously; a link still being made arrives through `promise`.
  onShareAppMessage():
    WechatMiniprogram.Page.ICustomShareContent | WechatMiniprogram.Page.IAsyncCustomShareContent {
    if (ride.shareToken) return { title: shareTitle, path: sharePath(ride.shareToken) }
    return {
      title: shareTitle,
      path: sharePath(''),
      promise: ride
        .share()
        .catch(() => '')
        .then((token) => ({ title: shareTitle, path: sharePath(token) })),
    }
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
})
