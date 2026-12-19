// Driver flow as an explicit state machine:
//   offline -> listening -> enRoute (accepted) -> waiting (arrived) -> listening
import { codeOf, message, now, request, toast, watchOffers } from '../../services/api'
import { active, cellsAround } from '../../services/dispatch'
import type { Detail, Offer, Session } from '../../services/contract'
import { DutyTracker, position } from '../../services/location'
import { Alerts, announce } from '../../services/alerts'
import { signIn } from '../../services/session'
import { Actions, Epoch, Poller } from '../../services/task'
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
  private away = false
  private connection = ''
  private locationOff = false
  private online$: WechatMiniprogram.OnNetworkStatusChangeCallback = ({ isConnected }) => {
    if (isConnected) this.poller.soon()
  }
  private guided = !!wx.getStorageSync('driver-guide-v1')
  private tracker = new DutyTracker()
  private alerts = new Alerts()
  private feed: { cells: string; stop: () => void } | null = null
  private epoch = new Epoch()
  private poller = new Poller(
    () => this.refresh(),
    () => this.paint(),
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
  private paint() {
    if (!this.session) return
    const listening = this.phase === 'listening'
    this.view.render(
      present({
        session: this.session,
        phase: this.phase,
        order: this.order,
        offers: listening ? this.offers : [],
        spotlight: listening && this.guided ? this.spotlight : '',
        current: this.current,
        updatedAt: this.updatedAt,
        connection: this.connection,
        locationOff: this.locationOff,
        sound: this.alerts.sound,
        firstRun: !this.guided,
        now: now(),
      }),
    )
    this.alerts.screen(this.online)
  }
  async show() {
    const token = this.epoch.next()
    try {
      const s = await signIn()
      if (this.epoch.stale(token)) return
      if (!s.verified) return this.view.leave('/pages/entry/index')
      if (!s.driver) return this.view.leave('/pages/passenger/index')
      this.session = s
      this.order = s.driverOrder ? await request('get', { id: s.driverOrder }) : null
      if (this.epoch.stale(token)) return
      if (this.order) this.offers = []
      this.view.render({ ready: true, error: '' })
      this.paint()
      if (this.away) {
        this.away = false
        if (this.phase === 'listening') toast('离开期间可能错过叫车，已刷新')
      }
      this.poller.start()
      wx.onNetworkStatusChange?.(this.online$)
      if (this.online) await this.track()
    } catch (e) {
      if (!this.epoch.stale(token)) this.view.render({ ready: false, error: message(e) })
    }
  }
  hide() {
    this.epoch.next()
    this.poller.stop()
    this.tracker.stop()
    this.closeFeed()
    this.alerts.quiet()
    this.alerts.screen(false)
    // The typings give on/off different callback types for the same function.
    wx.offNetworkStatusChange?.(this.online$ as unknown as WechatMiniprogram.OffNetworkStatusChangeCallback)
  }
  // The page went to the background: warn about missed calls on return.
  leave() {
    if (this.phase === 'listening') this.away = true
    this.hide()
  }
  close() {
    this.hide()
    this.alerts.stop()
  }
  private async track() {
    try {
      await this.tracker.start((e) => {
        this.connection = message(e)
        this.paint()
      })
      this.current = this.tracker.get() || (await position(true))
      this.locationOff = false
      this.poller.soon()
    } catch {
      this.locationOff = true
      this.paint()
    }
  }
  openSettings() {
    wx.openSetting({
      success: ({ authSetting }) => {
        if (authSetting['scope.userLocation']) void this.track()
      },
    })
  }
  private closeFeed() {
    this.feed?.stop()
    this.feed = null
  }
  // Keep live watches on the grid cells around the driver; reopen when they move to new cells.
  private ensureFeed(p: Place) {
    if (!this.session) return
    const radius = this.session.radius
    if (this.feed && (this.feed.cells === 'demo' || this.feed.cells === cellsAround(p, radius).join(','))) return
    this.closeFeed()
    this.feed = watchOffers(
      p,
      radius,
      () => this.poller.soon(),
      () => {
        this.closeFeed()
        this.poller.soon()
      },
    )
  }
  // Returns the delay before the next refresh. With the live feed this is only a safety net.
  private async refresh(): Promise<number> {
    const token = this.epoch.current
    if (!this.session) return 30000
    try {
      if (this.order && active(this.order)) {
        const o = await request('get', { id: this.order.id })
        if (this.epoch.stale(token)) return 1000
        if (!active(o)) {
          toast(o.status === 'cancelled' ? '乘客已取消叫车' : '订单已结束')
          this.order = null
          await this.show()
          return 5000
        }
        this.order = o
        this.connection = ''
        this.paint()
        return 10000
      }
      if (!this.online) return 60000
      const p = this.tracker.get() || this.current
      if (!p) return 3000
      const rows = await request('nearby', { location: p })
      if (this.epoch.stale(token)) return 1000
      this.current = p
      this.offers = rows
      this.updatedAt = Date.now()
      this.connection = ''
      const fresh = this.alerts.offers(rows.map((o) => ({ id: o.id, text: announce(o.meters, o.pickup) })))
      if (fresh) this.spotlight = fresh.id
      else if (!rows.some((o) => o.id === this.spotlight)) this.spotlight = ''
      this.ensureFeed(p)
      this.paint()
      return this.feed ? 30000 : 8000
    } catch (e) {
      if (this.epoch.stale(token)) return 1000
      this.connection = message(e)
      this.offers = []
      this.paint()
      if (codeOf(e) === 'DRIVER_REVOKED') this.view.leave('/pages/passenger/index')
      return 10000
    }
  }
  async duty() {
    const online = !this.online
    // Still inside the driver's tap: unlock audio for later alerts.
    if (online) this.alerts.prepare()
    this.updatedAt = 0
    this.spotlight = ''
    const location = online ? await position(true) : undefined
    await request('duty', online ? { online, location } : { online })
    if (!online) this.closeFeed()
    await this.show()
  }
  async accept(id: string) {
    this.alerts.quiet()
    const ticket = await request('accept', { id, location: await position(true) })
    // Confirmation the driver can feel without looking at the screen.
    if (ticket.status === 'accepted') wx.vibrateShort?.({ type: 'heavy' })
    this.spotlight = ''
    if (ticket.status === 'expired') toast('订单已超时')
    await this.show()
  }
  async advance() {
    if (!this.order) return
    const ticket = await request(this.order.status === 'arrived' ? 'complete' : 'arrive', {
      id: this.order.id,
    })
    if (ticket.status === 'completed') {
      toast('已完成，继续听单')
      this.order = null
    }
    await this.show()
  }
  async cancel(reason: string) {
    if (!this.order) return
    await request('cancel', { id: this.order.id, reason })
    this.order = null
    await this.show()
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
    const code = codeOf(e)
    if (code === 'ORDER_TAKEN') toast('已被其他司机抢走')
    else toast(message(e))
    if (code === 'DRIVER_REVOKED') return this.view.leave('/pages/passenger/index')
    this.spotlight = ''
    await this.show()
  }
}
