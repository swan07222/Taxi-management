// Driver flow as an explicit state machine:
//   offline -> listening -> enRoute (accepted) -> waiting (arrived) -> riding (boarded) -> listening
//   listening <-> paused (休息: on duty, location still reported, no calls)
import { codeOf, message, now, request, toast, watchOffers, watchOrder } from '../../services/api'
import { active, cellsAround, distance } from '../../shared/domain/dispatch'
import { endedNotice, offRoute, openOffers, phaseOf, refreshFailure, restedSince } from './rules'
import type { Phase } from './rules'
import type { Detail, Offer, Session } from '../../shared/contracts/orders'
import { DutyTracker, position } from '../../services/location'
import { Alerts, announce } from '../../services/alerts'
import { call, sendSos } from '../../services/device'
import { signIn } from '../../services/session'
import { Subscription } from '../../services/subscription'
import { Actions, Epoch, NetworkRecovery, Poller } from '../../services/task'
import { present, receipt } from './view'
import type { Place } from '../../shared/domain/dispatch'

export type { Phase } from './rules'
export interface View {
  render(data: Record<string, unknown>): void
  leave(url: string): void
}

const dutyKey = 'driver-duty-since'
const pauseKey = 'driver-paused-at'
function storedDuty() {
  const since = wx.getStorageSync(dutyKey)
  return typeof since === 'number' && since > 0 ? since : 0
}
export class DriverController {
  session: Session | null = null
  order: Detail | null = null
  readonly actions: Actions
  private offers: Offer[] = []
  private spotlight = ''
  private current: Place | null = null
  private gpsAt = 0
  private pausedAt = Number(wx.getStorageSync(pauseKey)) || 0
  private updatedAt = 0
  private lastCompleted = ''
  private visible = false
  private away = false
  alertUntil = 0
  private connection = ''
  private locationOff = false
  private positionRevision = 0
  private presenceLost = false
  private route: { latitude: number; longitude: number }[] = []
  // Bumped whenever the route is asked for or dropped, so an older reply cannot draw over it.
  private routeRevision = 0
  // When this shift started, kept in memory so the once-a-second repaint does not read storage.
  private dutySince = storedDuty()
  private network = new NetworkRecovery(
    () => void this.show(),
    () => {
      this.epoch.next()
      this.poller.stop()
      this.tracker.stop()
      this.closeFeed()
      this.connection = '网络已断开，恢复后将自动刷新'
      this.clearOffers()
      this.view.render({ error: this.connection })
      this.paint()
    },
    () => {
      this.closeFeed()
      this.poller.soon()
    },
  )
  private guided = !!wx.getStorageSync('driver-guide-v1')
  private tracker = new DutyTracker()
  private alerts = new Alerts()
  private feed = new Subscription()
  private epoch = new Epoch()
  private poller = new Poller(
    () => this.refresh(),
    () => this.tick(),
  )
  constructor(private view: View) {
    this.actions = new Actions((busy) => view.render({ busy }))
  }
  get online() {
    return !!this.session?.driver?.online
  }
  get phase(): Phase {
    return phaseOf(this.order, this.online, !!this.session?.driver?.paused)
  }
  private tick() {
    if (this.phase === 'paused') return this.paint()
    if (this.phase !== 'listening') return
    const fresh = openOffers(this.offers, now())
    if (fresh.length < this.offers.length) {
      this.offers = fresh
      if (this.spotlight && !fresh.some((o) => o.id === this.spotlight)) {
        this.spotlight = ''
        this.alerts.quiet()
      }
      this.poller.soon()
    }
    if (this.offers.length || this.spotlight || this.updatedAt) this.paint()
  }
  private paint() {
    if (!this.session || !this.visible) return
    const listening = this.phase === 'listening'
    this.view.render(
      present({
        session: this.session,
        phase: this.phase,
        order: this.order,
        offers: listening ? this.offers : [],
        spotlight: listening ? this.spotlight : '',
        current: this.current,
        gpsAt: this.gpsAt,
        pausedAt: this.pausedAt,
        updatedAt: this.updatedAt,
        connection: this.connection,
        locationOff: this.locationOff,
        sound: this.alerts.sound,
        firstRun: !this.guided,
        polling: !this.feed.active && !!this.updatedAt,
        now: now(),
        route: this.route,
        dutyHours: this.dutySince ? (Date.now() - this.dutySince) / 3600000 : 0,
      }),
    )
    this.alerts.screen(this.online)
  }
  async show() {
    this.hide()
    this.visible = true
    // The sound setting may have changed on the settings page while this page was hidden.
    this.alerts.reload()
    const token = this.epoch.next()
    this.network.start()
    this.view.render({ error: '', offers: [], focus: null, focusMap: null })
    try {
      const s = await signIn()
      if (this.epoch.stale(token)) return
      if (!s.verified) return this.view.leave('/pages/entry/index')
      if (!s.driver) return this.view.leave('/pages/passenger/index')
      const restored = s.driverOrder ? await request('get', { id: s.driverOrder }) : null
      if (this.epoch.stale(token)) return
      this.session = s
      if (!s.driver.online || s.driverOrder) this.alertUntil = 0
      this.order = restored
      if (!restored || restored.status !== 'riding') this.dropRoute()
      this.dutySince = storedDuty()
      if (s.driver.online && !this.dutySince) this.startDuty(Date.now())
      if (!s.driver.online) this.startDuty(0)
      this.network.ready()
      this.connection = ''
      this.current = null
      this.presenceLost = false
      if (restored && active(restored)) this.watchPickup(restored)
      this.view.render({ ready: true, error: '' })
      this.paint()
      if (this.away) {
        this.away = false
        if (this.phase === 'listening') toast('离开期间可能错过叫车，正在刷新')
      }
      this.poller.start()
      if (this.online) await this.track()
    } catch (e) {
      if (this.epoch.stale(token)) return
      this.view.render({ ready: false, error: message(e) })
      if (['NETWORK', 'INTERNAL', 'FORBIDDEN'].includes(codeOf(e))) this.network.retry()
    }
  }
  hide(keepLocation = false) {
    this.visible = false
    this.epoch.next()
    this.poller.stop()
    if (!keepLocation) this.tracker.stop()
    this.closeFeed()
    this.clearOffers()
    this.alerts.screen(false)
    this.network.stop()
  }
  private clearOffers() {
    this.offers = []
    this.spotlight = ''
    this.updatedAt = 0
    this.alerts.offers([])
    this.alerts.quiet()
  }
  // The page went to the background: warn about missed calls on return.
  // During a booking the passenger is watching the car, so location keeps reporting.
  leave() {
    if (this.phase === 'listening') this.away = true
    const booked = this.phase === 'enRoute' || this.phase === 'waiting' || this.phase === 'riding'
    const alert = this.phase === 'listening' && this.tracker.background && Date.now() < this.alertUntil
    if (booked) this.tracker.keepForOrder()
    else if (alert) this.tracker.keepUntil(this.alertUntil)
    this.hide(booked || alert)
  }
  close() {
    this.lastCompleted = ''
    this.hide()
    this.alerts.stop()
  }
  private lostPosition(error: unknown) {
    this.positionRevision++
    this.presenceLost = true
    this.locationOff = !codeOf(error)
    this.connection = this.locationOff ? '' : message(error)
    if (this.phase === 'listening') {
      this.closeFeed()
      this.clearOffers()
    }
    this.paint()
    if (codeOf(error) === 'STATE_CHANGED') this.network.retry()
    if (codeOf(error) === 'DRIVER_REVOKED') this.view.leave('/pages/passenger/index')
  }
  private async track() {
    const token = this.epoch.current
    try {
      await this.tracker.start(
        (e) => {
          if (this.epoch.stale(token)) return
          this.lostPosition(e)
        },
        (point) => {
          if (this.epoch.stale(token)) return
          const moved = !this.current || distance(this.current, point) >= 30
          this.gpsAt = Date.now()
          this.current = point
          if (!moved && !this.locationOff && !this.connection) this.paint()
          if (moved) this.positionRevision++
          this.presenceLost = false
          if (moved || this.locationOff || this.connection) {
            this.locationOff = false
            this.connection = ''
            this.paint()
            this.poller.soon()
          }
        },
      )
      if (this.epoch.stale(token)) return
      const point = this.tracker.get() || (await position(true))
      if (this.epoch.stale(token)) return
      this.current = point
      this.locationOff = false
      this.paint()
      this.poller.soon()
    } catch (e) {
      if (this.epoch.stale(token)) return
      this.lostPosition(e)
    }
  }
  openSettings() {
    wx.openSetting({
      success: ({ authSetting }) => {
        if (authSetting['scope.userLocation']) {
          this.locationOff = false
          this.paint()
          if (this.online) void this.show()
        }
      },
    })
  }
  private closeFeed() {
    this.feed.stop()
  }
  private watchPickup(order: Detail) {
    this.feed.ensure(
      'order:' + order.id,
      (changed, failed) => watchOrder(order, changed, failed),
      () => this.poller.soon(),
    )
  }
  private ensureFeed(p: Place, response: Offer[]) {
    if (!this.session) return
    const cells = cellsAround(p, this.session.radius)
    this.feed.ensure(
      cells.join(','),
      (changed, failed) => watchOffers(response, changed, failed),
      () => this.poller.soon(),
    )
  }
  // Returns the delay before the next refresh. With the live feed this is only a safety net.
  private async refresh(): Promise<number> {
    const token = this.epoch.current
    const revision = this.positionRevision
    if (!this.session) return 30000
    try {
      if (this.order && active(this.order)) return await this.refreshTrip(this.order.id, token)
      return await this.refreshOffers(token, revision)
    } catch (e) {
      if (this.epoch.stale(token)) return 1000
      const failure = refreshFailure(codeOf(e), {
        hasOrder: !!this.order,
        listening: this.phase === 'listening',
        outdated: revision !== this.positionRevision,
      })
      if (failure.kind === 'reassigned') {
        this.order = null
        this.dropRoute()
        this.closeFeed()
        this.paint()
        toast('订单已改派，请查看最新订单')
        await this.show()
        return 1000
      }
      if (failure.kind === 'ignore') return 1000
      this.connection = message(e)
      this.clearOffers()
      this.paint()
      if (failure.retry) this.network.retry()
      if (failure.leave) this.view.leave(failure.leave)
      return 10000
    }
  }
  private async refreshTrip(id: string, token: number) {
    const o = await request('get', { id })
    if (this.epoch.stale(token)) return 1000
    if (!active(o)) {
      toast(endedNotice(o))
      this.order = null
      await this.show()
      return 5000
    }
    this.current = this.tracker.get() || this.current
    this.order = o
    this.watchPickup(o)
    // Off the planned road: plan again from here.
    if (o.status === 'riding' && this.current && offRoute(this.current, this.route)) void this.reroute(true)
    if (!this.presenceLost) this.connection = ''
    this.paint()
    return 10000
  }
  private async refreshOffers(token: number, revision: number) {
    if (!this.online || this.phase === 'paused') return 60000
    if (this.locationOff || this.presenceLost) return 5000
    const p = this.tracker.get() || this.current
    if (!p) return 3000
    const rows = await request('nearby', { location: p })
    if (this.epoch.stale(token)) return 1000
    if (revision !== this.positionRevision || this.presenceLost || this.locationOff) return 1000
    this.current = p
    // Keep the original response for its socket ticket, but never ring for a
    // call that has already expired by the time we receive the list.
    this.offers = openOffers(rows, now())
    this.updatedAt = Date.now()
    this.connection = ''
    const fresh = this.alerts.offers(
      this.offers.map((o) => ({
        id: o.id,
        assignedUntil: o.assignedUntil,
        text: announce(o.meters, o.pickup),
      })),
    )
    if (fresh) this.spotlight = fresh.id
    else if (!this.offers.some((o) => o.id === this.spotlight)) this.spotlight = ''
    this.ensureFeed(p, rows)
    this.paint()
    return this.feed.active ? 30000 : 5000
  }
  async duty() {
    const token = this.epoch.current
    const online = !this.online
    // Still inside the driver's tap: unlock audio for later alerts.
    if (online) this.alerts.prepare()
    this.updatedAt = 0
    this.spotlight = ''
    let location: Place | undefined
    if (online) {
      try {
        location = await position(true)
        if (this.epoch.stale(token)) return
        this.locationOff = false
      } catch {
        if (this.epoch.stale(token)) return
        this.locationOff = true
        this.paint()
        return
      }
    } else this.locationOff = false
    await request('duty', online ? { online, location } : { online })
    this.startDuty(online ? Date.now() : 0)
    if (!online) {
      this.alertUntil = 0
      this.closeFeed()
      this.alerts.offers([])
    }
    if (this.visible) await this.show()
  }
  // 休息 / 继续听单. Location keeps reporting so staff still see the car.
  async pause() {
    const paused = this.phase !== 'paused'
    if (!paused) this.alerts.prepare()
    await request('pause', { paused })
    // A long enough break restarts the fatigue reminder.
    if (paused) {
      this.pausedAt = Date.now()
      wx.setStorageSync(pauseKey, this.pausedAt)
    } else if (restedSince(wx.getStorageSync(pauseKey), Date.now())) this.startDuty(Date.now())
    this.clearOffers()
    if (paused) this.closeFeed()
    if (this.visible) await this.show()
  }
  async accept(id: string) {
    const offer = this.offers.find((o) => o.id === id)
    this.alerts.quiet()
    const token = this.epoch.current
    let location: Place
    try {
      location = await position(true)
    } catch {
      if (this.epoch.stale(token)) return
      this.locationOff = true
      this.clearOffers()
      this.paint()
      return
    }
    if (this.epoch.stale(token)) return
    if (offer?.assignedUntil && (!this.assigned(id) || offer.assignedUntil <= now())) {
      this.poller.soon()
      return toast('指派已结束，请查看最新订单')
    }
    const ticket = await request('accept', { id, location })
    // Confirmation the driver can feel without looking at the screen.
    if (ticket.status === 'accepted') wx.vibrateShort?.({ type: 'heavy' })
    this.spotlight = ''
    if (ticket.status === 'expired') toast('这单已超时，已刷新附近叫车')
    if (this.visible) await this.show()
  }
  async advance(action: 'arrive' | 'board' | 'complete', extras: { amount: number; reason: string }[] = []) {
    if (!this.order) return
    const id = this.order.id
    let ticket
    if (action === 'arrive') {
      // The server accepts 已到达 only near the pickup, so it needs the freshest fix there is.
      const location = this.tracker.get() || this.current || (await position(true).catch(() => null))
      if (this.order?.id !== id) return
      ticket = await request('arrive', location ? { id, location } : { id })
    } else ticket = await request(action, action === 'complete' ? { id, extras } : { id })
    if (ticket.status === 'completed') {
      this.lastCompleted = id
      this.view.render({ lastId: id, summary: null, showReceipt: true })
      void request('get', { id })
        .then((detail) => {
          if (this.lastCompleted === id && detail.trip) this.view.render({ summary: receipt(detail.trip) })
        })
        .catch(() => {
          /* The receipt links to order detail for retry. */
        })
      this.order = null
      this.dropRoute()
    }
    if (ticket.status === 'riding' && this.order) {
      // Plan to the destination now, not to the pickup the stale order still points at.
      this.order = { ...this.order, status: 'riding' }
      this.dropRoute()
      void this.reroute(true)
    }
    if (this.visible) await this.show()
  }
  // 拒单: counts against the acceptance rate only when the call was assigned to this driver.
  assigned(id: string) {
    return openOffers(this.offers, now()).some((o) => o.id === id && !!o.assignedUntil)
  }
  async decline(id: string, reason: string) {
    this.alerts.quiet()
    await request('decline', { id, reason })
    this.offers = this.offers.filter((o) => o.id !== id)
    this.spotlight = ''
    this.paint()
    this.poller.soon()
  }
  // Calls go through the platform's masked number when one is configured.
  async contact() {
    if (!this.order) return
    const { phone, masked } = await request('contact', { id: this.order.id })
    if (masked) toast('已为你分配隐私号，通话可能被录音')
    call(phone)
  }
  // Draws the road route to the destination; asked again when the driver leaves it.
  async reroute(quiet = false) {
    const order = this.order
    const riding = order?.status === 'riding'
    const to = riding ? order.destination : order?.pickup
    const from = this.tracker.get() || this.current
    if (!order || !to || !from) return void (quiet || toast('暂无法获取当前位置或目的地'))
    const revision = ++this.routeRevision
    try {
      const r = await request('route', { from, to })
      // A newer plan was asked for, or the trip moved on (another order, or boarded since).
      if (revision !== this.routeRevision) return
      if (this.order?.id !== order.id || (this.order.status === 'riding') !== riding) return
      this.route = r.points
      if (!quiet) toast('已重新规划路线，约 ' + (r.meters / 1000).toFixed(1) + ' 公里')
      this.paint()
    } catch (e) {
      if (!quiet && revision === this.routeRevision) toast(message(e))
    }
  }
  private dropRoute() {
    this.routeRevision++
    this.route = []
  }
  private startDuty(since: number) {
    this.dutySince = since
    wx.setStorageSync(dutyKey, since)
  }
  sos(location?: Place) {
    return sendSos(
      this.order && active(this.order) ? this.order.id : undefined,
      location ?? this.tracker.recent(),
      true,
    )
  }
  async cancel(reason: string) {
    if (!this.order) return
    const ticket = await request('cancel', { id: this.order.id, reason })
    // 车辆故障 or a blocked road hands the call back for another driver instead of ending it.
    toast(ticket.status === 'pending' ? '已取消，这单将转给其他司机' : '订单已取消')
    this.order = null
    if (this.visible) await this.show()
  }
  silence() {
    this.alerts.quiet()
  }
  dismiss() {
    this.spotlight = ''
    this.alerts.quiet()
    this.paint()
  }
  toggleSound() {
    this.alerts.toggle()
    this.paint()
  }
  finishGuide() {
    this.guided = true
    wx.setStorageSync('driver-guide-v1', true)
    this.paint()
  }
  failed = async (e: unknown) => {
    if (!this.visible) return
    const code = codeOf(e)
    if (code === 'ORDER_TAKEN') toast('其他司机已接单')
    else toast(message(e))
    if (code === 'DRIVER_REVOKED') return this.view.leave('/pages/passenger/index')
    this.spotlight = ''
    if (this.visible) await this.show()
  }
}
