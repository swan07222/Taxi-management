import { deadline, request, simulator } from './api'
import { config } from '../config'
import { Place, distance } from '../shared/domain/dispatch'

export async function position(driver = false): Promise<Place> {
  if (simulator) return driver ? simulator.driverLocation() : simulator.places[0]
  const p = await deadline(wx.getLocation({ type: 'gcj02' }), 12000)
  return { latitude: p.latitude, longitude: p.longitude, name: '当前位置' }
}
// A failed GPS fix alone doesn't mean WeChat permission was denied.
export async function locationDenied(): Promise<boolean> {
  if (simulator) return false
  try {
    const { authSetting } = await deadline(wx.getSetting({}), 2000)
    return authSetting['scope.userLocation'] === false
  } catch {
    return false
  }
}
// Name a point through the server-side map key. Falls back to a generic label.
async function resolveAddress(location: Place): Promise<Place> {
  const info = await request('reverse', { location }).catch(() => ({ address: '' }))
  return { ...location, name: info.address || location.name }
}
export function describe(p: Omit<Place, 'name'>): Promise<Place> {
  return resolveAddress({ ...p, name: '地图选点' })
}
// The emergency dialog and confirmation can share a pending fix without waiting for the map label.
let pendingFix: Promise<Place> | undefined
export function sosPosition(driver = false): Promise<Place> {
  return (pendingFix ??= position(driver).finally(() => {
    pendingFix = undefined
  }))
}
export async function address(onFix: (p: Place) => void): Promise<Place> {
  const point = await sosPosition()
  onFix(point)
  return resolveAddress(point)
}
// Search for a place. The simulator offers its sample places instead of the map picker.
export async function choose(kind: 'pickup' | 'destination' = 'pickup'): Promise<Place> {
  if (simulator) {
    const list = simulator.places.slice(0, 6)
    const { tapIndex } = await wx.showActionSheet({
      alertText: kind === 'pickup' ? '选择上车地点' : '选择目的地',
      itemList: list.map((p) => p.name),
    })
    return list[tapIndex]
  }
  const p = await wx.chooseLocation({})
  // A dropped pin can come back with neither a name nor an address.
  const name = (p.name || p.address || '').trim() || '地图选点'
  return { name: name.slice(0, 120), latitude: p.latitude, longitude: p.longitude }
}
// Reporting continues past the visible driver page in two cases only:
//   'alert' - a one-time call subscription, until it expires or the server consumes it;
//   'order' - an accepted booking, until the server says the driver has no active order.
// With foreground-only location WeChat pauses this while the Mini Program itself is hidden;
// it still covers the driver opening another page (profile, account) mid-booking.
export class DutyTracker {
  background = false
  private until = 0
  private hold: '' | 'alert' | 'order' = ''
  keepUntil(ms: number) {
    this.hold = 'alert'
    this.until = ms
  }
  keepForOrder() {
    this.hold = 'order'
    this.until = 0
  }
  private last: Place | null = null
  private latest: Place | null = null
  private reportedAt = 0
  private lastAcquiredAt = 0
  private latestAt = 0
  private generation = 0
  // The generation of the latest start() call. WeChat has one location stream per Mini
  // Program, so a superseded start may only stop it if no newer start has asked for it since.
  private requested = 0
  private timer?: number
  private moving?: (p: WechatMiniprogram.OnLocationChangeListenerResult) => void
  async start(failed: (e: unknown) => void, reported: (point: Place) => void) {
    if (simulator || this.timer !== undefined) return
    const generation = ++this.generation
    this.requested = generation
    let background = false
    if (config.background) {
      try {
        await wx.startLocationUpdateBackground({ type: 'gcj02' })
        background = true
      } catch {
        if (generation !== this.generation) return
        await wx.startLocationUpdate({ type: 'gcj02' })
      }
    } else await wx.startLocationUpdate({ type: 'gcj02' })
    if (generation !== this.generation) {
      if (this.timer === undefined && this.requested === generation) wx.stopLocationUpdate({})
      return
    }
    this.background = background
    this.moving = (p) => {
      if (generation !== this.generation) return
      this.latestAt = Date.now()
      this.latest = { latitude: p.latitude, longitude: p.longitude, name: '司机位置' }
      if (this.background) void report()
    }
    let sending = false
    let nextFixAt = 0
    const send = async () => {
      if (generation !== this.generation || sending) return
      const now = Date.now()
      if (this.hold === 'alert' && now >= this.until) return this.stop()
      const sinceReport = now - this.reportedAt
      if (this.last && sinceReport < 9500) return
      const live = this.latest && now - this.latestAt < 30000 ? this.latest : null
      // A quiet GPS stream doesn't need a new one-shot fix on every timer tick.
      // Always get a fresh fix for the stationary heartbeat if the stream is stale.
      if (!live && this.last && now < nextFixAt && sinceReport < 39500) return
      sending = true
      try {
        const p = live || (await position(true))
        const acquiredAt = live ? this.latestAt : Date.now()
        if (generation !== this.generation) return
        if (!live) nextFixAt = now + 14500
        const moved = this.last ? distance(this.last, p) : Infinity
        const elapsed = Date.now() - this.reportedAt
        if (moved >= 150 || (moved >= 30 && elapsed >= 14500) || elapsed >= 39500) {
          const reply = await deadline(request('report', { location: p }), 12000)
          if (generation === this.generation && this.hold === 'alert' && !reply?.alertActive)
            return this.stop()
          if (generation === this.generation && this.hold === 'order' && reply?.activeOrder === false)
            return this.stop()
          if (generation === this.generation) {
            this.last = p
            this.lastAcquiredAt = acquiredAt
            this.reportedAt = Date.now()
            reported(p)
          }
        }
      } catch (error) {
        // Do not wait a stationary heartbeat before trying to re-establish presence.
        if (generation === this.generation) this.last = null
        throw error
      } finally {
        sending = false
      }
    }
    const report = () =>
      send().catch((e) => {
        if (generation !== this.generation) return
        // Mid-booking a lost signal or network blip must not end tracking: retry on the next tick.
        if (this.hold === 'order') return
        if (this.hold === 'alert') this.stop()
        else failed(e)
      })
    wx.onLocationChange(this.moving)
    this.timer = setInterval(report, 5000)
    await send()
  }
  recent() {
    const now = Date.now()
    if (this.latest && now - this.latestAt < 30000) return this.latest
    return this.last && now - this.lastAcquiredAt < 30000 ? this.last : undefined
  }
  get() {
    return this.latest && Date.now() - this.latestAt < 30000 ? this.latest : this.last
  }
  stop() {
    this.until = 0
    this.hold = ''
    this.background = false
    ++this.generation
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
      if (this.moving) wx.offLocationChange(this.moving)
      this.moving = undefined
      wx.stopLocationUpdate({})
    }
    this.latest = null
    this.last = null
    this.reportedAt = 0
  }
}
