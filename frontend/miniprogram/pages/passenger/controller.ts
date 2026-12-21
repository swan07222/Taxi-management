// Passenger flow as an explicit state machine:
//   idle -> calling -> matched -> arrived -> riding -> done
//                \-> closed (cancelled or expired) -> idle
import { deadline, message, now, request, subscribeTrip, toast, watchOrder, codeOf } from '../../services/api'
import { active, Place } from '../../shared/domain/dispatch'
import type { Detail, Session, Spot } from '../../shared/contracts/orders'
import { call } from '../../services/device'
import { describe, choose, locationDenied, position } from '../../services/location'
import { signIn, takePickup } from '../../services/session'
import { Subscription } from '../../services/subscription'
import { Actions, Epoch, NetworkRecovery, Poller } from '../../services/task'
import { present, waitingTimes } from './view'

export type Phase = 'idle' | 'calling' | 'matched' | 'arrived' | 'riding' | 'done' | 'closed'
export function phaseOf(order: Detail | null): Phase {
  switch (order?.status) {
    case undefined:
      return 'idle'
    case 'pending':
      return 'calling'
    case 'accepted':
      return 'matched'
    case 'arrived':
      return 'arrived'
    case 'riding':
      return 'riding'
    case 'completed':
      return 'done'
    default:
      return 'closed'
  }
}
// A trip remembered on this phone is reopened only to rate it, shortly after drop-off.
const resumeWindow = 2 * 3600000
export function resumable(order: Detail, at: number) {
  return (
    order.status === 'completed' &&
    !order.rated &&
    !!order.completedAt &&
    at - order.completedAt < resumeWindow
  )
}
export interface View {
  render(data: Record<string, unknown>): void
  leave(url: string): void
}
type Point = { latitude: number; longitude: number }

export class PassengerController {
  session: Session | null = null
  order: Detail | null = null
  pickup: Place | null = null
  destination: Place | null = null
  available: number | null = null
  private locating = false
  private gesturing = false
  get resolving() {
    return this.locating || this.gesturing
  }
  private locationFailure: 'denied' | 'unavailable' | null = null
  recent: Place[] = []
  // Note for the driver, such as "在南门等" or "带婴儿车".
  note = ''
  // Recommended pickup points near the chosen spot, from staff's list of common pickup points.
  spots: Spot[] = []
  private spotsFor = ''
  // Share link token for the current trip, fetched ahead so the share sheet can use it at once.
  shareToken = ''
  private shareFor = ''
  private sharing?: Promise<string>
  private shareFailed = false
  private get shareable() {
    return this.phase === 'matched' || this.phase === 'arrived' || this.phase === 'riding'
  }
  get currentShareToken() {
    return this.shareable && this.order?.id === this.shareFor ? this.shareToken : ''
  }
  readonly actions: Actions
  private epoch = new Epoch()
  private poller = new Poller(
    () => this.refresh(),
    () => this.tick(),
  )
  private subscription = new Subscription()
  private selection = 0
  private requestKey = ''
  private visible = false
  private network = new NetworkRecovery(
    () => void this.show(),
    () => {
      this.epoch.next()
      this.poller.stop()
      this.stopWatch()
      this.available = null
      this.paint()
      const connection = '网络已断开，恢复后将自动刷新'
      this.view.render({ connection, error: connection })
    },
    () => {
      this.stopWatch()
      this.poller.soon()
    },
  )
  constructor(private view: View) {
    this.actions = new Actions((busy) => view.render({ busy }))
  }
  private get recentKey() {
    return 'recent-places-' + (this.session?.uid || '')
  }
  get phase() {
    return phaseOf(this.order)
  }
  private get lastKey() {
    return 'last-order-' + (this.session?.uid || '')
  }
  // A new booking (or none) must not inherit the previous trip's share link or rating form.
  private track() {
    const id = this.order?.id || ''
    if (id === this.shareFor) return
    this.shareFor = id
    this.shareToken = ''
    this.sharing = undefined
    this.shareFailed = false
    this.view.render({ stars: 5, picked: [], comment: '', complaining: false })
  }
  private paint() {
    if (!this.session) return
    this.track()
    if (!this.shareable) {
      this.sharing = undefined
      this.shareToken = ''
      this.shareFailed = false
    } else if (this.visible && !this.shareToken && !this.sharing && !this.shareFailed) void this.share()
    this.view.render(
      present({
        session: this.session,
        phase: this.phase,
        order: this.order,
        pickup: this.pickup,
        destination: this.destination,
        available: this.available,
        resolving: this.resolving,
        locationFailure: this.locationFailure,
        recent: this.recent,
        spots: this.spots,
      }),
    )
  }
  // Keep the bound coordinates in sync so reselecting the pre-drag point moves the map back.
  private recenter(p: Point) {
    this.view.render({ mapLat: p.latitude, mapLng: p.longitude })
  }
  async show() {
    this.hide()
    this.visible = true
    const token = this.epoch.next()
    this.network.start()
    this.view.render({ error: '' })
    try {
      const s = await signIn()
      if (this.epoch.stale(token)) return
      if (!s.verified) return this.view.leave('/pages/entry/index')
      this.session = s
      this.deadlineChecked = false
      this.recent = wx.getStorageSync(this.recentKey) || []
      const id = s.passengerOrder || wx.getStorageSync(this.lastKey)
      // Reopening the app after a trip: the remembered one is not the trip already on screen.
      const restoring = !s.passengerOrder && this.order?.id !== id
      if (id && !s.blocked) {
        let order: Detail | null = await request('get', { id }).catch((e) => {
          // Only discard a local history pointer. A reservation reported by
          // login must be reconciled before allowing another booking.
          if (
            s.passengerOrder ||
            !['STATE_CHANGED', 'INVALID', 'FORBIDDEN', 'DRIVER_REVOKED'].includes(codeOf(e))
          )
            throw e
          if (!this.epoch.stale(token)) wx.removeStorageSync(this.lastKey)
          return null
        })
        if (this.epoch.stale(token)) return
        if (order && restoring && !resumable(order, now())) {
          wx.removeStorageSync(this.lastKey)
          order = null
        }
        this.order = order
        if (order) {
          if (active(order)) this.watch(order)
          this.requestKey = ''
          this.locationFailure = null
          this.view.render({ unnamed: false })
          this.pickup = order.pickup
          this.destination = order.destination
          this.recenter(order.pickup)
        }
      } else if (!this.order || active(this.order) || s.blocked) this.order = null
      const selected = takePickup()
      if (selected && !this.order && !s.blocked) this.pickup = selected
      this.network.ready()
      this.view.render({ ready: true, error: '', connection: '' })
      this.paint()
      this.poller.start()
      if (this.phase === 'idle' && !this.pickup && !s.blocked) await this.locate()
      else if (this.pickup) this.recenter(this.pickup)
    } catch (e) {
      if (this.epoch.stale(token)) return
      this.view.render({ ready: false, error: message(e) })
      if (['NETWORK', 'INTERNAL'].includes(codeOf(e))) this.network.retry()
    }
  }
  hide() {
    this.visible = false
    this.epoch.next()
    this.selection++
    this.gesturing = false
    if (this.locating) {
      this.pickup = null
      this.locating = false
    }
    this.poller.stop()
    this.stopWatch()
    this.network.stop()
  }
  private stopWatch() {
    this.subscription.stop()
  }
  private watch(order: { id: string }) {
    this.subscription.ensure(
      order.id,
      (changed, failed) => watchOrder(order, changed, failed),
      () => this.poller.soon(),
    )
  }
  // Returns the delay before the next refresh.
  private async refresh(): Promise<number> {
    const token = this.epoch.current
    if (!this.session || this.session.blocked) return 30000
    try {
      const o = this.order
      if (o && active(o)) {
        const next = await request('get', { id: o.id })
        if (this.epoch.stale(token) || o !== this.order) return 1000
        this.order = next
        if (active(next)) this.watch(next)
        else this.stopWatch()
        this.view.render({ connection: '' })
        this.paint()
        if (next.status === 'pending') return this.subscription.active ? 30000 : 5000
        return active(next) ? 10000 : 30000
      }
      if (!o && this.pickup && !this.resolving) {
        const selected = this.pickup
        const { available } = await request('availability', { location: selected })
        if (this.epoch.stale(token) || selected !== this.pickup || this.resolving) return 1000
        this.available = available
        const key = selected.latitude.toFixed(3) + ',' + selected.longitude.toFixed(3)
        if (key !== this.spotsFor) {
          const rows = await request('spots', { location: selected }).catch(() => null)
          if (this.epoch.stale(token) || selected !== this.pickup || this.resolving) return 1000
          // Only a successful reply marks this spot as done; a failure is asked again next time.
          if (rows) this.spotsFor = key
          this.spots = Array.isArray(rows) ? rows.filter((p) => p.name !== selected.name) : []
        }
        this.view.render({ connection: '' })
        this.paint()
      }
      return 30000
    } catch (e) {
      if (!this.epoch.stale(token)) {
        this.view.render({ connection: message(e) })
        if (this.phase === 'idle') {
          this.available = null
          this.paint()
        }
      }
      return 10000
    }
  }
  private deadlineChecked = false
  private tick() {
    if (this.phase === 'calling' && this.order) {
      const times = waitingTimes(this.order)
      this.view.render(times)
      if (times.checking && !this.deadlineChecked) {
        this.deadlineChecked = true
        this.poller.soon()
      }
    }
  }
  async locate() {
    if (this.phase !== 'idle') return
    this.view.render({ unnamed: false })
    const selection = ++this.selection
    this.locationFailure = null
    this.locating = true
    this.paint()
    const token = this.epoch.current
    try {
      const p = await position()
      if (this.epoch.stale(token) || selection !== this.selection || this.phase !== 'idle') return
      this.recenter(p)
      await this.moved(p)
    } catch {
      if (this.epoch.stale(token) || selection !== this.selection) return
      const denied = !this.pickup && (await locationDenied())
      if (this.epoch.stale(token) || selection !== this.selection) return
      this.locating = false
      if (this.pickup) toast('无法定位，已保留原上车点')
      // Without a pickup the passenger needs a way forward, not a toast.
      this.locationFailure = denied ? 'denied' : 'unavailable'
      this.paint()
    }
  }
  openSettings() {
    wx.openSetting({
      success: ({ authSetting }) => {
        if (authSetting['scope.userLocation']) void this.locate()
      },
    })
  }
  pickRecent(index: number) {
    const place = this.recent[index]
    if (!place || this.phase !== 'idle' || place.name === this.pickup?.name) return
    this.destination = place
    this.requestKey = ''
    this.paint()
  }
  private remember(place: Place | null) {
    if (!place) return
    this.recent = [place, ...this.recent.filter((p) => p.name !== place.name)].slice(0, 4)
    wx.setStorageSync(this.recentKey, this.recent)
  }
  // WeChat identifies a pinch or a drag only at gesture end. Block booking
  // immediately, but keep the selected stop and any lookup until a drag is confirmed.
  beginGesture() {
    this.gesturing = true
    this.paint()
  }
  endGesture(center?: Promise<Point>) {
    this.gesturing = false
    if (center) return this.moved(center)
    this.paint()
  }
  async moved(center: Point | Promise<Point>) {
    if (this.phase !== 'idle') return
    const selection = ++this.selection
    this.pickup = null
    this.locationFailure = null
    this.locating = true
    this.available = null
    this.view.render({ unnamed: false })
    this.paint()
    const p = await deadline(Promise.resolve(center), 4000).catch(() => null)
    if (selection !== this.selection || this.phase !== 'idle') return
    const place = p && (await describe(p).catch(() => null))
    if (selection !== this.selection || this.phase !== 'idle') return
    this.pickup = place?.name === '地图选点' ? null : place
    this.spots = []
    this.spotsFor = ''
    if (p && !this.gesturing) this.recenter(p)
    this.view.render({ unnamed: !this.pickup })
    this.locating = false
    this.requestKey = ''
    if (this.destination && this.destination.name === place?.name) this.destination = null
    this.paint()
    this.poller.soon()
  }
  async search(kind: 'pickup' | 'destination') {
    if (this.phase !== 'idle' || this.actions.running) return
    let place: Place
    try {
      place = await choose(kind)
    } catch (e) {
      if (!String((e as { errMsg?: string }).errMsg).includes('cancel'))
        toast('未能打开地点搜索，请检查定位权限')
      return
    }
    if (this.phase !== 'idle' || this.actions.running) return
    if (kind === 'pickup') {
      return this.selectPickup(place)
    }
    this.destination = place.name === this.pickup?.name ? null : place
    this.requestKey = ''
    this.paint()
  }
  clearDestination() {
    this.destination = null
    this.requestKey = ''
    this.paint()
  }
  async call() {
    const s = this.session
    if (!s || s.blocked || (this.order && active(this.order))) return
    if (!this.pickup || this.resolving) return toast('请先确定上车地点')
    const pickup = this.pickup,
      destination = this.destination
    const token = this.epoch.current
    // The subscription prompt must stay inside the user's tap.
    const subscriptions = await subscribeTrip()
    if (this.epoch.stale(token)) return
    this.requestKey ||= Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
    const note = this.note.trim().slice(0, 40)
    const ticket = await request('create', {
      requestId: this.requestKey,
      pickup,
      destination,
      subscribed: subscriptions.includes('accepted'),
      subscriptions,
      ...(note ? { note } : {}),
    })
    if (this.epoch.stale(token)) {
      // A write may have committed during a reconnect. Restore from the server
      // instead of painting a stale ticket or repeating the booking.
      if (this.visible) await this.show()
      return
    }
    this.deadlineChecked = false
    this.requestKey = ''
    this.order = { ...ticket, pickup, destination }
    this.paint()
    this.poller.soon()
    this.remember(destination)
    wx.setStorageSync(this.lastKey, ticket.id)
    const current = this.order
    const next = await request('get', { id: ticket.id })
    if (this.epoch.stale(token) || this.order !== current) return
    this.order = next
    if (this.visible && active(next)) this.watch(next)
    this.paint()
    this.poller.soon()
  }
  async cancel(reason = '') {
    if (!this.order) return
    const id = this.order.id
    const token = this.epoch.current
    await request('cancel', reason ? { id, reason } : { id })
    if (this.epoch.stale(token)) return
    this.stopWatch()
    const next = await request('get', { id })
    if (this.epoch.stale(token) || this.order?.id !== id) return
    this.order = next
    this.view.render({ connection: '' })
    this.paint()
  }
  pickSpot(index: number) {
    const spot = this.spots[index]
    if (!spot || this.phase !== 'idle') return
    this.selectPickup({ name: spot.name, latitude: spot.latitude, longitude: spot.longitude })
  }
  private selectPickup(place: Place) {
    this.selection++
    this.locating = false
    this.locationFailure = null
    this.pickup = place
    this.spots = []
    this.spotsFor = ''
    this.view.render({ unnamed: false })
    if (this.destination?.name === place.name) this.destination = null
    this.available = null
    this.requestKey = ''
    this.recenter(place)
    this.poller.soon()
    this.paint()
  }
  // Calls go through the platform's masked number when one is configured.
  async contact() {
    if (!this.order) return
    const { phone, masked } = await request('contact', { id: this.order.id })
    if (masked) toast('已为你分配隐私号，通话可能被录音')
    call(phone)
  }
  share(): Promise<string> {
    if (!this.order || !this.shareable) return Promise.resolve('')
    this.track()
    if (this.currentShareToken) return Promise.resolve(this.currentShareToken)
    if (this.sharing) return this.sharing
    const id = this.order.id
    this.shareFailed = false
    this.view.render({ shareState: 'preparing' })
    const pending = request('share', { id })
      .then(
        (result) => result.token?.trim() || '',
        () => '',
      )
      .then((token) => {
        if (this.sharing !== pending || this.order?.id !== id || !this.shareable) return ''
        this.sharing = undefined
        this.shareToken = token
        this.shareFailed = !token
        this.view.render({ shareState: token ? 'ready' : 'failed' })
        return token
      })
    this.sharing = pending
    return pending
  }
  // Tells staff before the phone dials 110: the alert carries the trip and the last position.
  async sos() {
    const location = await position(false).catch(() => undefined)
    // Failures reach device.emergency, which retries and tells the passenger whether staff heard.
    await request('sos', {
      id: this.order && active(this.order) ? this.order.id : undefined,
      location,
    })
  }
  async rate(stars: number, tags: string[], comment: string) {
    if (!this.order) return
    await request('rate', { id: this.order.id, stars, tags, comment })
    this.order = { ...this.order, rated: true }
    toast('感谢评价')
    this.paint()
  }
  async complain(category: string, content: string) {
    if (!this.order) return
    await request('complain', { id: this.order.id, category, content })
    this.order = { ...this.order, complained: true }
    toast('已提交，客服会尽快处理')
    this.paint()
  }
  home() {
    this.stopWatch()
    this.note = ''
    wx.removeStorageSync(this.lastKey)
    this.order = null
    this.view.render({ connection: '', unnamed: false, noted: false })
    this.destination = null
    this.pickup = null
    this.available = null
    this.paint()
    void this.locate()
  }
  again() {
    wx.removeStorageSync(this.lastKey)
    return this.call()
  }
  failed = async (e: unknown) => {
    if (!this.visible) return
    toast(message(e))
    if (['NETWORK', 'INTERNAL'].includes(codeOf(e))) {
      this.view.render({ connection: '连接中断，请重试以确认叫车状态' })
      if (this.requestKey) await this.show()
    }
    if (['PHONE_REQUIRED', 'UNAUTHENTICATED', 'TERMS_REQUIRED'].includes(codeOf(e)))
      this.view.leave('/pages/entry/index')
    else if (codeOf(e) === 'STATE_CHANGED' || codeOf(e) === 'ACTIVE_ORDER') await this.show()
  }
}
