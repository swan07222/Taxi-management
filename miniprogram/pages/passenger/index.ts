import { simulator } from '../../services/api'
import { typeScale } from '../../services/display'
import { PassengerController } from './controller'
import { changes } from '../../services/task'
import { call, emergency } from '../../services/device'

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
    ride.home()
  },
  cancel() {
    wx.showModal({
      title: '确定取消叫车吗？',
      content: '取消后，司机将无法继续接您。',
      confirmText: '取消叫车',
      cancelText: '继续等待',
      success: ({ confirm }) => {
        if (confirm) void ride.actions.run(() => ride.cancel(), ride.failed)
      },
    })
  },
  callDriver() {
    call(ride.order?.driver?.phone || '')
  },
  sos() {
    void emergency()
  },
  account() {
    wx.navigateTo({ url: '/pages/account/index' })
  },
})
