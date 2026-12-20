// Driver flow as an explicit state machine:
//   offline -> listening -> enRoute (accepted) -> waiting (arrived) -> listening
import { codeOf, message, now, request, toast, watchOffers, watchOrder } from '../../services/api'
import { active, cellsAround, distance } from '../../services/dispatch'
import type { Detail, Offer, Session } from '../../services/contract'
import { DutyTracker, position } from '../../services/location'
import { Alerts, announce } from '../../services/alerts'
import { signIn } from '../../services/session'
import { Subscription } from '../../services/subscription'
import { Actions, Epoch, NetworkRecovery, Poller } from '../../services/task'
import { present } from './view'
import type { Place } from '../../services/dispatch'

export type Phase = 'offline' | 'listening' | 'enRoute' | 'waiting'
export interface View {
  render(data: Record<string, unknown>): void
  leave(url: string): void
}

export class DriverController {
  session: Session | null = null
  order: Detail | null = null
  readonly actions: Actions
  private offers: Offer[] = []
  private spotlight = ''
  private current: Place | null = null
  private updatedAt = 0
  private visible = false
  private away = false
  alertUntil = 0
  private connection = ''
  private locationOff = false
  private positionRevision = 0
  private presenceLost = false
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
    if (this.order && active(this.order)) return this.order.status === 'arrived' ? 'waiting' : 'enRoute'
    return this.online ? 'listening' : 'offline'
  }
  private tick() {
    if (this.phase !== 'listening') return
    const fresh = this.offers.filter((o) => o.expiresAt > now())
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
        updatedAt: this.updatedAt,
        connection: this.connection,
        locationOff: this.locationOff,
        sound: this.alerts.sound,
        firstRun: !this.guided,
        polling: !this.feed.active && !!this.updatedAt,
        now: now(),
      }),
    )
    this.alerts.screen(this.online)
  }
  async show() {
    this.hide()
    this.visible = true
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
      if (['NETWORK', 'INTERNAL'].includes(codeOf(e))) this.network.retry()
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
  leave() {
    if (this.phase === 'listening') this.away = true
    const keep = this.phase === 'listening' && this.tracker.background && Date.now() < this.alertUntil
    if (keep) this.tracker.keepUntil(this.alertUntil)
    this.hide(keep)
  }
  close() {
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
          this.current = point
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
      if (this.order && active(this.order)) {
        const o = await request('get', { id: this.order.id })
        if (this.epoch.stale(token)) return 1000
        if (!active(o)) {
          toast(
            o.cancelBy === 'admin'
              ? '平台已结束本次叫车'
              : o.status === 'cancelled'
                ? '乘客已取消叫车'
                : '订单已结束',
          )
          this.order = null
          await this.show()
          return 5000
        }
        this.current = this.tracker.get() || this.current
        this.order = o
        this.watchPickup(o)
        if (!this.presenceLost) this.connection = ''
        this.paint()
        return 10000
      }
      if (!this.online) return 60000
      if (this.locationOff || this.presenceLost) return 5000
      const p = this.tracker.get() || this.current
      if (!p) return 3000
      const rows = await request('nearby', { location: p })
      if (this.epoch.stale(token)) return 1000
      if (revision !== this.positionRevision || this.presenceLost || this.locationOff) return 1000
      this.current = p
      // Keep the original response for its socket ticket, but never ring for a
      // call that has already expired by the time we receive the list.
      const receivedAt = now()
      this.offers = rows.filter((o) => o.expiresAt > receivedAt)
      this.updatedAt = Date.now()
      this.connection = ''
      const fresh = this.alerts.offers(
        this.offers.map((o) => ({ id: o.id, text: announce(o.meters, o.pickup) })),
      )
      if (fresh) this.spotlight = fresh.id
      else if (!this.offers.some((o) => o.id === this.spotlight)) this.spotlight = ''
      this.ensureFeed(p, rows)
      this.paint()
      return this.feed.active ? 30000 : 5000
    } catch (e) {
      if (this.epoch.stale(token)) return 1000
      if (this.phase === 'listening' && revision !== this.positionRevision) return 1000
      this.connection = message(e)
      this.clearOffers()
      this.paint()
      if (codeOf(e) === 'STATE_CHANGED') this.network.retry()
      if (codeOf(e) === 'TERMS_REQUIRED') this.view.leave('/pages/entry/index')
      if (codeOf(e) === 'DRIVER_REVOKED') this.view.leave('/pages/passenger/index')
      return 10000
    }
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
    if (!online) {
      this.alertUntil = 0
      this.closeFeed()
      this.alerts.offers([])
    }
    if (this.visible) await this.show()
  }
  async accept(id: string) {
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
    const ticket = await request('accept', { id, location })
    // Confirmation the driver can feel without looking at the screen.
    if (ticket.status === 'accepted') wx.vibrateShort?.({ type: 'heavy' })
    this.spotlight = ''
    if (ticket.status === 'expired') toast('这单已超时，已刷新附近叫车')
    if (this.visible) await this.show()
  }
  async advance(action: 'arrive' | 'complete') {
    if (!this.order) return
    const ticket = await request(action, {
      id: this.order.id,
    })
    if (ticket.status === 'completed') {
      toast('已完成，继续听单')
      this.order = null
    }
    if (this.visible) await this.show()
  }
  async cancel(reason: string) {
    if (!this.order) return
    await request('cancel', { id: this.order.id, reason })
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
