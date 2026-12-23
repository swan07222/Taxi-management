// Passenger flow as an explicit state machine:
//   idle -> calling -> matched -> arrived -> riding -> done
//                \-> closed (cancelled or expired) -> idle
import { deadline, message, now, request, subscribeTrip, toast, watchOrder, codeOf } from '../../services/api'
import { active, distance, Place } from '../../shared/domain/dispatch'
import type { Detail, Session, Spot } from '../../shared/contracts/orders'
import { call, sendSos } from '../../services/device'
import { choose, locationDenied, position } from '../../services/location'
import { signIn, takePickup } from '../../services/session'
import { Subscription } from '../../services/subscription'
import { Actions, Epoch, NetworkRecovery, Poller } from '../../services/task'
import { canContact, present, waitingTimes } from './view'
import { hasAssignedDriver, phaseOf, resumable } from './rules'

export { phaseOf, resumable, type Phase } from './rules'
type ShareLink =
  { state: 'preparing'; pending: Promise<string> } | { state: 'ready'; token: string } | { state: 'failed' }

export interface View {
  render(data: Record<string, unknown>): void
  leave(url: string): void
  // Moves a map the passenger has panned: binding unchanged coordinates again does nothing.
  center?(p: Point): void
}
type Point = { latitude: number; longitude: number }
// Close enough to tell one doorway from the next.
export const pickupScale = 16
// The name of a pickup known only by its place on the map.
const pinName = '地图选点'
// Different places can share a name, above all two unnamed pins.
const samePlace = (a: Place | null, b: Place | null) =>
  !!a && !!b && a.name === b.name && distance(a, b) < 300

export class PassengerController {
  session: Session | null = null
  order: Detail | null = null
  pickup: Place | null = null
  destination: Place | null = null
  available: number | null = null
  // The passenger's own last GPS fix, shown on the map as a dot. Refreshed at most every 30 s.
  here: Place | null = null
  private hereAt = 0
  // The last map centre whose address lookup failed on the network, for an explicit retry.
  private lookupCenter: Point | null = null
  // The settled map centre, and whether the passenger dragged it there.
  private center: Point | null = null
  private dragged = false
  // The page was hidden before the dragged pin got its address.
  private interrupted = false
  // Set by the page when a map outside booking was panned.
  adrift = false
  private searching = false
  private gestureTimer?: number
  private pickupNotice?: { pickup: Place; text: string }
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
  private trackedId = ''
  private link?: ShareLink
  get shareToken() {
    return this.link?.state === 'ready' ? this.link.token : ''
  }
  get currentShareToken() {
    return hasAssignedDriver(this.phase) && this.order?.id === this.trackedId ? this.shareToken : ''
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
    if (id === this.trackedId) return
    this.trackedId = id
    this.link = undefined
    this.view.render({
      stars: 0,
      tagChoices: [],
      picked: [],
      comment: '',
      complaining: false,
      // 撤销 belongs to the driver of the previous trip.
      undoId: '',
    })
  }
  private prepareShare() {
    this.track()
    if (!hasAssignedDriver(this.phase)) this.link = undefined
    // Prefetch once. A failed request waits for an explicit tap to retry.
    else if (this.visible && !this.link) void this.share()
  }
  private paint() {
    if (!this.session) return
    this.prepareShare()
    this.view.render(
      present({
        session: this.session,
        pickupAnnouncement: this.pickupNotice?.pickup === this.pickup ? this.pickupNotice.text : undefined,
        phase: this.phase,
        order: this.order,
        pickup: this.pickup,
        destination: this.destination,
        available: this.available,
        resolving: this.resolving,
        locationFailure: this.locationFailure,
        recent: this.recent,
        spots: this.spots,
        here: this.here,
      }),
    )
  }
  // Update the position dot without disturbing the camera or the pickup. Failures keep the old dot.
  private async refreshHere(token: number) {
    if (Date.now() - this.hereAt < 30000) return
    this.hereAt = Date.now()
    const p = await position().catch(() => null)
    if (!p || this.epoch.stale(token)) return
    this.here = p
    this.paint()
  }
  // Keep the bound coordinates in sync so reselecting the pre-drag point moves the map back.
  private recenter(p: Point) {
    this.view.render({ mapLat: p.latitude, mapLng: p.longitude })
    if (this.adrift) this.view.center?.(p)
    this.adrift = false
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
      this.pickupNotice = undefined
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
      // The server holds no open call. If an earlier booking did reach it, that call is over, and
      // sending its key again would return it instead of calling a taxi.
      if (!s.passengerOrder) this.requestKey = ''
      const selected = takePickup()
      if (selected && !this.order && !s.blocked) this.pickup = selected
      this.network.ready()
      this.view.render({ ready: true, error: '', connection: '' })
      this.paint()
      this.poller.start()
      // Closing the place picker must not throw away a pin still waiting to be confirmed.
      const waiting = this.dragged && !!this.center
      const interrupted = this.interrupted
      this.interrupted = false
      // Finish naming the spot the passenger dragged to, instead of replacing it with their own position.
      if (this.phase === 'idle' && !this.pickup && !s.blocked && interrupted && this.center)
        await this.moved(this.center)
      else if (this.phase === 'idle' && !this.pickup && !s.blocked && !waiting) await this.locate()
      else if (this.pickup) this.recenter(this.pickup)
    } catch (e) {
      if (this.epoch.stale(token)) return
      // A failed refresh must not hide a trip already on screen, or its emergency button, behind
      // the splash. Without one, the splash stays: an unreconciled booking must block rebooking.
      if (this.session && this.order && active(this.order)) {
        this.view.render({ ready: true, error: '', connection: message(e) })
        this.paint()
      } else this.view.render({ ready: false, error: message(e) })
      if (['NETWORK', 'INTERNAL'].includes(codeOf(e))) this.network.retry()
    }
  }
  hide() {
    this.visible = false
    this.epoch.next()
    this.selection++
    this.gesturing = false
    clearTimeout(this.gestureTimer)
    if (this.locating) {
      this.interrupted = this.dragged && !!this.center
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
    void this.refreshHere(token)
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
        const { available, announcement } = await request('availability', { location: selected })
        if (this.epoch.stale(token) || selected !== this.pickup || this.resolving) return 1000
        this.available = available
        this.pickupNotice = announcement === undefined ? undefined : { pickup: selected, text: announcement }
        const key = selected.latitude.toFixed(3) + ',' + selected.longitude.toFixed(3)
        if (key !== this.spotsFor) {
          const rows = await request('spots', { location: selected }).catch(() => null)
          if (this.epoch.stale(token) || selected !== this.pickup || this.resolving) return 1000
          // Only a successful reply marks this spot as done; a failure is asked again next time.
          if (rows) this.spotsFor = key
          // Staff may list two spots with one name; keep the first so each chip is distinct.
          const names = new Set([selected.name])
          this.spots = Array.isArray(rows)
            ? rows.filter((p) => !names.has(p.name) && !!names.add(p.name))
            : []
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
    // The lost-item contact window closes while the receipt is open.
    if (this.phase === 'done' && this.order) this.view.render({ canContact: canContact(this.order, now()) })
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
    this.dragged = false
    this.locating = true
    this.paint()
    const token = this.epoch.current
    try {
      const p = await position()
      if (this.epoch.stale(token) || selection !== this.selection || this.phase !== 'idle') return
      this.here = p
      this.hereAt = Date.now()
      this.view.render({ mapScale: pickupScale })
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
    if (!place || this.phase !== 'idle') return
    if (samePlace(place, this.pickup)) return toast('目的地与上车点相同')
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
    // A begin without a matching end (an interrupted touch) must not leave booking disabled.
    clearTimeout(this.gestureTimer)
    this.gestureTimer = setTimeout(() => {
      if (this.gesturing) this.endGesture()
    }, 5000) as unknown as number
    this.paint()
  }
  endGesture(center?: Promise<Point>) {
    clearTimeout(this.gestureTimer)
    this.gesturing = false
    if (center) {
      this.dragged = true
      return this.moved(center)
    }
    this.paint()
  }
  async moved(center: Point | Promise<Point>) {
    if (this.phase !== 'idle') return
    const selection = ++this.selection
    this.pickup = null
    this.center = null
    this.locationFailure = null
    this.locating = true
    this.available = null
    this.view.render({ unnamed: false, lookupFailed: false })
    this.paint()
    const p = await deadline(Promise.resolve(center), 4000).catch(() => null)
    if (selection !== this.selection || this.phase !== 'idle') return
    this.center = p
    // Tell "no address here" apart from a failed request, which deserves a retry.
    let failed = false
    const place: Place | null = p
      ? await request('reverse', { location: { ...p, name: pinName } }).then(
          (info) => ({ latitude: p.latitude, longitude: p.longitude, name: info?.address || pinName }),
          () => {
            failed = true
            return null
          },
        )
      : null
    if (selection !== this.selection || this.phase !== 'idle') return
    this.pickup = place?.name === pinName ? null : place
    this.lookupCenter = failed && p ? p : null
    this.spots = []
    this.spotsFor = ''
    if (p && !this.gesturing) this.recenter(p)
    this.view.render({ unnamed: !this.pickup, lookupFailed: failed })
    this.locating = false
    this.requestKey = ''
    if (samePlace(this.destination, this.pickup)) {
      this.destination = null
      toast('目的地与上车点相同，已清除目的地')
    }
    this.paint()
    this.poller.soon()
  }
  // No address is known here, but the passenger confirms the spot under the pin.
  usePin() {
    if (this.phase !== 'idle' || this.resolving || this.pickup) return
    if (!this.center) return toast('无法读取标记位置，请搜索上车地点')
    this.selectPickup({ latitude: this.center.latitude, longitude: this.center.longitude, name: pinName })
  }
  retryLookup() {
    if (this.lookupCenter) return this.moved(this.lookupCenter)
  }
  async search(kind: 'pickup' | 'destination') {
    // A double tap must not open the picker twice.
    if (this.phase !== 'idle' || this.actions.running || this.searching) return
    this.searching = true
    let place: Place
    try {
      const pickup = this.pickup || this.center || this.here
      place = await choose((kind === 'destination' && this.destination) || pickup)
    } catch (e) {
      if (!String((e as { errMsg?: string }).errMsg).includes('cancel'))
        toast('未能打开地点搜索，请检查定位权限')
      return
    } finally {
      this.searching = false
    }
    if (!place || this.phase !== 'idle' || this.actions.running) return
    if (kind === 'pickup') {
      return this.selectPickup(place)
    }
    if (samePlace(place, this.pickup)) {
      toast('目的地与上车点相同')
      return
    }
    this.destination = place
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
    // The booking exists. A failed follow-up read is left to the poller, not shown as an error.
    const next = await request('get', { id: ticket.id }).catch(() => null)
    if (!next || this.epoch.stale(token) || this.order !== current) return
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
    this.view.render({ unnamed: false, lookupFailed: false, mapScale: pickupScale })
    if (samePlace(this.destination, place)) {
      this.destination = null
      toast('目的地与上车点相同，已清除目的地')
    }
    this.available = null
    this.requestKey = ''
    this.recenter(place)
    this.poller.soon()
    this.paint()
  }
  // Calls go through the platform's masked number when one is configured.
  async contact() {
    if (!this.order) return
    const token = this.epoch.current
    const { phone, masked } = await request('contact', { id: this.order.id })
    if (this.epoch.stale(token) || !this.visible) return
    // The dialer hides a toast at once, so the recording notice needs a confirmation.
    if (masked) {
      const { confirm } = await wx.showModal({
        title: '隐私号通话',
        content: '已为您分配隐私号，通话可能被录音。',
        confirmText: '拨打',
        cancelText: '取消',
      })
      if (!confirm || this.epoch.stale(token)) return
    }
    call(phone)
  }
  share(): Promise<string> {
    if (!this.order || !hasAssignedDriver(this.phase)) return Promise.resolve('')
    this.track()
    if (this.link?.state === 'ready') return Promise.resolve(this.link.token)
    if (this.link?.state === 'preparing') return this.link.pending
    const id = this.order.id
    this.view.render({ shareState: 'preparing' })
    const pending = request('share', { id })
      .then(
        (result) => (typeof result?.token === 'string' ? result.token.trim() : ''),
        () => '',
      )
      .then((token) => {
        if (this.link?.state !== 'preparing' || this.link.pending !== pending) return ''
        if (this.order?.id !== id || !hasAssignedDriver(this.phase)) {
          this.link = undefined
          return ''
        }
        this.link = token ? { state: 'ready', token } : { state: 'failed' }
        this.view.render({ shareState: this.link.state })
        return token
      })
    this.link = { state: 'preparing', pending }
    return pending
  }
  sos(location?: Place) {
    return sendSos(this.order && active(this.order) ? this.order.id : undefined, location)
  }
  async rate(stars: number, tags: string[], comment: string) {
    if (!this.order) return
    const id = this.order.id
    await request('rate', { id, stars, tags, comment })
    if (this.order?.id !== id || !this.visible) return
    this.order = { ...this.order, rated: true }
    toast('感谢评价')
    this.paint()
  }
  async complain(category: string, content: string) {
    if (!this.order) return
    const id = this.order.id
    const result = await request('complain', { id, category, content })
    if (this.order?.id !== id || !this.visible) return
    this.order = { ...this.order, complained: true }
    this.view.render({ complaining: false })
    toast(result?.duplicate ? '此订单已有投诉，未重复提交' : '已提交，客服会尽快处理')
    this.paint()
  }
  home() {
    this.stopWatch()
    this.note = ''
    wx.removeStorageSync(this.lastKey)
    this.order = null
    this.view.render({ connection: '', unnamed: false, lookupFailed: false, noted: false })
    this.destination = null
    this.pickup = null
    this.center = null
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
