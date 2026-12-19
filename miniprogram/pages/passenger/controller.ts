// Passenger flow as an explicit state machine:
//   idle -> calling -> matched -> arrived -> done
//                \-> closed (cancelled or expired) -> idle
import { message, request, simulator, subscribe, toast, watchOrder, codeOf } from '../../services/api'
import { active, Place } from '../../services/dispatch'
import type { Detail, Session } from '../../services/contract'
import { describe, choose, position } from '../../services/location'
import { signIn } from '../../services/session'
import { Actions, Epoch, Poller } from '../../services/task'
import { present } from './view'

export type Phase = 'idle' | 'calling' | 'matched' | 'arrived' | 'done' | 'closed'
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
    case 'completed':
      return 'done'
    default:
      return 'closed'
  }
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
  available = 0
  resolving = false
  // Drivers who were near the pickup when the call went out, shown while waiting.
  notified = 0
  locationOff = false
  recent: Place[] = []
  readonly actions: Actions
  private epoch = new Epoch()
  private poller = new Poller(
    () => this.refresh(),
    () => this.tick(),
  )
  private unwatch: (() => void) | null = null
  private watchedId = ''
  private selection = 0
  private requestKey = ''
  // Retry at once when the phone gets its connection back.
  private online: WechatMiniprogram.OnNetworkStatusChangeCallback = ({ isConnected }) => {
    if (isConnected) this.poller.soon()
  }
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
  private paint() {
    if (!this.session) return
    this.view.render(
      present({
        session: this.session,
        phase: this.phase,
        order: this.order,
        pickup: this.pickup,
        destination: this.destination,
        available: this.available,
        resolving: this.resolving,
        notified: this.notified,
        locationOff: this.locationOff,
        recent: this.recent,
      }),
    )
  }
  // Move the map only on purpose (locate, search), never in reply to the user's own drag.
  private recenter(p: Point) {
    this.view.render({ mapLat: p.latitude, mapLng: p.longitude })
  }
  async show() {
    const token = this.epoch.next()
    try {
      const s = await signIn()
      if (this.epoch.stale(token)) return
      if (!s.verified) return this.view.leave('/pages/entry/index')
      this.session = s
      this.recent = wx.getStorageSync(this.recentKey) || []
      const id = s.passengerOrder || (simulator ? '' : wx.getStorageSync(this.lastKey))
      if (id && !s.blocked) {
        const order = await request('get', { id })
        if (this.epoch.stale(token)) return
        this.order = order
        this.pickup = order.pickup
        this.destination = order.destination
        this.recenter(order.pickup)
      } else if (!this.order || active(this.order)) this.order = null
      this.view.render({ ready: true, error: '' })
      this.paint()
      this.poller.start()
      wx.onNetworkStatusChange?.(this.online)
      if (this.phase === 'idle' && !this.pickup) await this.locate()
      else if (this.pickup) this.recenter(this.pickup)
    } catch (e) {
      if (!this.epoch.stale(token)) this.view.render({ ready: false, error: message(e) })
    }
  }
  hide() {
    this.epoch.next()
    this.poller.stop()
    this.stopWatch()
    // The typings give on/off different callback types for the same function.
    wx.offNetworkStatusChange?.(this.online as unknown as WechatMiniprogram.OffNetworkStatusChangeCallback)
  }
  private stopWatch() {
    this.unwatch?.()
    this.unwatch = null
    this.watchedId = ''
  }
  private watch(id: string) {
    if (this.watchedId === id || !this.session) return
    this.stopWatch()
    this.watchedId = id
    this.unwatch = watchOrder(
      this.session.uid,
      id,
      () => this.poller.soon(),
      () => {
        this.unwatch = null
        this.poller.soon()
      },
    )
  }
  // Returns the delay before the next refresh.
  private async refresh(): Promise<number> {
    const token = this.epoch.current
    if (!this.session || this.session.blocked) return 30000
    try {
      const o = this.order
      if (o && active(o)) {
        if (o.status === 'pending') this.watch(o.id)
        const next = await request('get', { id: o.id })
        if (this.epoch.stale(token)) return 1000
        this.order = next
        if (next.status !== 'pending') this.stopWatch()
        this.view.render({ connection: '' })
        this.paint()
        if (next.status === 'pending') return this.unwatch ? 30000 : 5000
        return active(next) ? 10000 : 30000
      }
      if (!o && this.pickup && !this.resolving) {
        const selected = this.pickup
        const { available } = await request('availability', { location: selected })
        if (this.epoch.stale(token) || selected !== this.pickup) return 1000
        this.available = available
        this.view.render({ connection: '' })
        this.paint()
      }
      return 30000
    } catch (e) {
      if (!this.epoch.stale(token)) this.view.render({ connection: message(e) })
      return 10000
    }
  }
  private tick() {
    if (this.phase === 'calling') this.paint()
  }
  async locate() {
    const token = this.epoch.current
    try {
      const p = await position()
      if (this.epoch.stale(token) || this.phase !== 'idle') return
      this.locationOff = false
      this.recenter(p)
      await this.moved(p)
    } catch {
      // Without a pickup the passenger needs a way forward, not a toast.
      this.locationOff = true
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
  // The map stopped under the centre pin: that point is the pickup.
  async moved(p: Point) {
    if (this.phase !== 'idle') return
    const selection = ++this.selection
    this.resolving = true
    this.available = 0
    this.paint()
    const place = await describe(p)
    if (selection !== this.selection || this.phase !== 'idle') return
    this.pickup = place
    this.resolving = false
    this.requestKey = ''
    if (this.destination && this.destination.name === place.name) this.destination = null
    this.paint()
    this.poller.soon()
  }
  async search(kind: 'pickup' | 'destination') {
    if (this.phase !== 'idle') return
    let place: Place
    try {
      place = await choose()
    } catch {
      return
    }
    if (kind === 'pickup') {
      this.locationOff = false
      this.selection++
      this.resolving = false
      this.pickup = place
      this.available = 0
      this.recenter(place)
      this.poller.soon()
    } else this.destination = place.name === this.pickup?.name ? null : place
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
    // The subscription prompt must stay inside the user's tap.
    const subscribed = await subscribe()
    this.requestKey ||= Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
    const ticket = await request('create', { requestId: this.requestKey, pickup, destination, subscribed })
    this.requestKey = ''
    this.notified = this.available
    this.remember(destination)
    if (!simulator) wx.setStorageSync(this.lastKey, ticket.id)
    this.order = await request('get', { id: ticket.id })
    this.paint()
    this.poller.soon()
  }
  async cancel() {
    if (!this.order) return
    const id = this.order.id
    await request('cancel', { id })
    this.stopWatch()
    this.order = await request('get', { id })
    this.paint()
  }
  home() {
    if (!simulator) wx.removeStorageSync(this.lastKey)
    this.order = null
    this.destination = null
    this.pickup = null
    this.available = 0
    this.paint()
    void this.locate()
  }
  again() {
    if (!simulator) wx.removeStorageSync(this.lastKey)
    this.order = null
    this.paint()
    return this.call()
  }
  failed = async (e: unknown) => {
    toast(message(e))
    if (codeOf(e) === 'PHONE_REQUIRED' || codeOf(e) === 'UNAUTHENTICATED') this.view.leave('/pages/entry/index')
    else if (codeOf(e) === 'STATE_CHANGED' || codeOf(e) === 'ACTIVE_ORDER') await this.show()
  }
}
