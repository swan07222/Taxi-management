import {
  configured,
  message,
  now,
  observe,
  request,
  simulator,
  subscribe,
  toast,
} from '../../services/api'
import { active, Place, Role } from '../../services/dispatch'
import type { Detail, Offer, Session } from '../../services/contract'
import { address, position, DutyTracker } from '../../services/location'
import { Alerts, announce } from '../../services/alerts'
import { elapsed, present } from './presenter'

interface View {
  render: (data: Record<string, unknown>) => void
}
export class RideController {
  private session?: Session
  private pickup: Place | null = null
  private destination: Place | null = null
  private current: Place | null = null
  private offers: Offer[] = []
  private available = 0
  private tracker = new DutyTracker()
  private alerts = new Alerts()
  private visible = false
  private timer?: number
  private unwatch: (() => void) | null = null
  private watchedId = ''
  private pollAt = 0
  private revision = 0
  private selection = 0
  private pendingKey = ''
  private running = false
  private reading = false
  private loggedIn = false
  private spotlight = ''
  private updatedAt = 0
  private away = false
  private guided = !!wx.getStorageSync('driver-guide-v1')
  order: Detail | null = null
  role: Role = 'passenger'
  constructor(private view: View) {}
  get online() {
    return !!this.session?.driver?.online
  }
  private listening() {
    return this.role === 'driver' && this.online && !this.order
  }
  private freshness() {
    if (!this.updatedAt) return { updated: '正在查找附近叫车…', stale: false }
    const s = Math.floor((Date.now() - this.updatedAt) / 1000)
    return { updated: s < 2 ? '刚刚更新' : '最后更新 ' + s + ' 秒前', stale: s > 20 }
  }
  private paint() {
    if (!this.visible || !this.session) return
    const view = present(
      this.session,
      this.role,
      this.order,
      this.offers,
      this.pickup,
      this.destination,
      this.current,
      this.available,
    )
    const listening = this.listening()
    this.view.render({
      ...view,
      ...this.freshness(),
      focus: listening ? view.offers.find((o) => o.id === this.spotlight) || null : null,
      sound: this.alerts.sound,
      firstRun: this.role === 'driver' && !this.guided,
      ready: true,
      error: '',
      signedOut: false,
    })
    this.alerts.screen(this.role === 'driver' && this.online)
  }
  hide() {
    this.visible = false
    this.revision++
    clearInterval(this.timer)
    this.tracker.stop()
    this.alerts.quiet()
    this.alerts.screen(false)
    this.unwatch?.()
    this.unwatch = null
    this.watchedId = ''
  }
  // The page went to the background: remember to warn the driver about missed calls on return.
  leave() {
    if (this.listening()) this.away = true
    this.hide()
  }
  close() {
    this.hide()
    this.alerts.stop()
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
  async show(code?: string) {
    this.hide()
    this.visible = true
    const token = this.revision
    if (!configured) {
      this.view.render({ ready: false, error: '平台尚未配置' })
      return
    }
    if (wx.getStorageSync('signedOut')) {
      this.view.render({ ready: false, signedOut: true })
      return
    }
    try {
      if (!simulator) await wx.requirePrivacyAuthorize({})
      const session = await request('login', code ? { code } : {})
      if (token !== this.revision) return
      this.session = session
      if (!session.driver) this.role = 'passenger'
      else if (simulator) this.role = simulator.role()
      else if (session.passengerOrder) this.role = 'passenger'
      else if (!this.loggedIn || code || session.driver.online || session.driverOrder)
        this.role = 'driver'
      this.loggedIn = true
      const driver = this.role === 'driver'
      const lastActive = !driver && this.order && active(this.order) ? this.order.id : ''
      const previous = !driver && !simulator ? wx.getStorageSync('pickup-' + session.uid) : ''
      const id = driver ? session.driverOrder : session.passengerOrder || lastActive || previous
      if (id && !session.blocked) {
        const order = await request('get', { id })
        if (token !== this.revision) return
        this.order = order
        this.pickup = order.pickup
        this.destination = order.destination
        if (!driver && !simulator) wx.setStorageSync('pickup-' + session.uid, id)
      } else if (driver || (this.order && active(this.order)) || session.blocked) {
        this.order = null
      }
      this.offers = []
      if (driver && !this.order) {
        this.pickup = null
        this.destination = null
        this.current = null
      }
      this.paint()
      if (session.blocked) return
      if (this.away) {
        this.away = false
        if (this.listening()) toast('离开期间可能错过叫车，已刷新')
      }
      this.timer = setInterval(() => this.tick(), 1000)
      if (driver && session.driver?.online) await this.track()
      else if (!driver && !this.pickup && !this.order) await this.locate()
      if (token === this.revision) await this.refresh()
    } catch (e) {
      if (token === this.revision) this.view.render({ ready: false, error: message(e) })
    }
  }
  async track() {
    try {
      await this.tracker.start((e) => this.view.render({ connection: message(e) }))
      this.current = this.tracker.get() || (await position(true))
      this.paint()
    } catch {
      this.view.render({ connection: '无法定位，请检查定位授权并重试' })
    }
  }
  private tick() {
    if (this.order?.status === 'pending') {
      this.view.render({ elapsed: elapsed(this.order.createdAt) })
      if (now() >= this.order.expiresAt) this.pollAt = 0
    }
    if (this.listening()) this.view.render(this.freshness())
    if (Date.now() >= this.pollAt) void this.refresh()
  }
  async refresh() {
    if (!this.visible || !this.session || this.session.blocked || this.reading || this.running) return
    const token = this.revision
    this.reading = true
    this.pollAt = Date.now() + 5000
    try {
      const driver = this.role === 'driver'
      if (this.order && active(this.order)) {
        const id = this.order.id
        if (!driver && this.order.status === 'pending' && this.watchedId !== id) {
          this.watchedId = id
          this.unwatch = observe(
            this.session.uid,
            id,
            () => {
              this.pollAt = 0
            },
            () => {
              this.unwatch = null
              this.pollAt = 0
            },
          )
        }
        const o = await request('get', { id })
        if (token !== this.revision) return
        this.order = o
        if (o.status !== 'pending') {
          this.unwatch?.()
          this.unwatch = null
          this.watchedId = ''
        }
        if (!active(o) && driver) {
          toast(o.status === 'cancelled' ? '乘客已取消叫车' : '订单已结束')
          this.order = null
          void this.show()
          return
        }
        if (o.status === 'pending' && this.unwatch) this.pollAt = Date.now() + 30000
      } else if (driver && this.session.driver?.online) {
        const p = this.tracker.get() || this.current
        if (!p) return
        const rows = await request('nearby', { location: p })
        if (token !== this.revision) return
        this.current = p
        this.offers = rows
        this.updatedAt = Date.now()
        const fresh = this.alerts.offers(
          rows.map((o) => ({ id: o.id, text: announce(o.meters, o.pickup) })),
        )
        if (fresh) this.spotlight = fresh.id
        else if (!rows.some((o) => o.id === this.spotlight)) this.spotlight = ''
      } else if (!driver && this.pickup && !this.order) {
        const selected = this.pickup
        const { available } = await request('availability', { location: selected })
        if (token !== this.revision || selected !== this.pickup) return
        this.available = available
        this.pollAt = Date.now() + 15000
      } else this.pollAt = Date.now() + 30000
      this.view.render({ connection: '' })
      this.paint()
    } catch (e) {
      if (token === this.revision) {
        this.offers = []
        this.available = 0
        this.paint()
        this.view.render({ connection: message(e) + '，点击重试' })
      }
    } finally {
      this.reading = false
    }
  }
  async run(fn: () => Promise<void>) {
    if (this.running || !this.visible) return
    this.running = true
    this.revision++
    this.view.render({ busy: true })
    try {
      await fn()
    } catch (e) {
      toast(message(e))
      if (this.visible) await this.show()
    } finally {
      this.running = false
      this.view.render({ busy: false })
      this.pollAt = 0
      this.paint()
    }
  }
  async locate() {
    const token = this.revision
    const selection = ++this.selection
    try {
      const p = await address()
      if (token !== this.revision || this.order || selection !== this.selection) return
      this.current = p
      if (p.name === '当前位置' && !simulator) {
        this.setPlace('pickup', null)
        toast('请在地图上确认上车地点')
      } else this.setPlace('pickup', p)
      await this.refresh()
    } catch {
      if (this.visible) toast('请开启定位或手动选择上车点')
    }
  }
  setPlace(kind: string, p: Place | null) {
    if (this.order) return
    if (kind === 'pickup') {
      this.selection++
      this.pickup = p
      this.available = 0
    } else this.destination = p
    if (this.pickup?.name === this.destination?.name) this.destination = null
    this.pendingKey = ''
    this.pollAt = 0
    this.paint()
  }
  async switchRole() {
    if (!this.session?.driver || (!simulator && (this.order || this.session.driver.online))) return
    this.role = this.role === 'driver' ? 'passenger' : 'driver'
    simulator?.changeRole(this.role)
    this.order = null
    this.pickup = null
    this.destination = null
    await this.show()
  }
  async duty() {
    const online = !this.session?.driver?.online
    // Still inside the driver's tap: unlock audio for later alerts.
    if (online) this.alerts.prepare()
    this.updatedAt = 0
    this.spotlight = ''
    const location = online ? await position(true) : undefined
    await request('duty', online ? { online, location } : { online })
    await this.show()
  }
  async accept(id: string) {
    this.alerts.quiet()
    const ticket = await request('accept', { id, location: await position(true) })
    this.spotlight = ''
    if (ticket.status === 'expired') toast('订单已超时')
    await this.show()
  }
  home() {
    if (this.session && !simulator) wx.removeStorageSync('pickup-' + this.session.uid)
    this.order = null
    this.destination = null
    this.pickup = null
    this.pendingKey = ''
    this.available = 0
    this.paint()
    void this.locate()
  }
  async primary() {
    if (this.role === 'driver') {
      if (!this.order) return this.duty()
      const ticket = await request(this.order.status === 'arrived' ? 'complete' : 'arrive', {
        id: this.order.id,
      })
      if (ticket.status === 'completed') {
        toast('已完成，继续听单')
        this.order = null
      }
      await this.show()
      return
    }
    if (this.order?.status === 'completed') {
      this.home()
      return
    }
    if (!this.session?.verified || this.session.blocked || (this.order && active(this.order))) return
    if (!this.pickup) {
      toast('请先选择上车点')
      return
    }
    // Keep the subscription request in the user's original tap stack.
    const pickup = this.pickup,
      destination = this.destination
    const subscribed = await subscribe()
    this.pendingKey ||= Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
    const ticket = await request('create', {
      requestId: this.pendingKey,
      pickup,
      destination,
      subscribed,
    })
    if (!simulator) wx.setStorageSync('pickup-' + this.session.uid, ticket.id)
    this.pendingKey = ''
    this.order = await request('get', { id: ticket.id })
  }
  async cancel(reason = '') {
    if (!this.order) return
    const id = this.order.id
    await request('cancel', { id, reason })
    if (this.role === 'driver') {
      this.order = null
      await this.show()
    } else {
      this.unwatch?.()
      this.unwatch = null
      this.watchedId = ''
      this.order = await request('get', { id })
    }
  }
}
