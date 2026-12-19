import { request, simulator } from './api'
import { config } from '../config'
import { Place, distance } from './dispatch'

export async function position(driver = false): Promise<Place> {
  if (simulator) return driver ? simulator.driverLocation() : simulator.places[0]
  const p = await wx.getLocation({ type: 'gcj02' })
  return { latitude: p.latitude, longitude: p.longitude, name: '当前位置' }
}
// Name a point through the server-side map key. Falls back to a generic label.
export async function describe(p: Omit<Place, 'name'>): Promise<Place> {
  const fallback = { ...p, name: '地图选点' }
  const info = await request('reverse', { location: fallback }).catch(() => ({ address: '' }))
  return { ...p, name: info.address || fallback.name }
}
export async function address(): Promise<Place> {
  const p = await position()
  const info = await request('reverse', { location: p }).catch(() => ({ address: '' }))
  return { ...p, name: info.address || p.name }
}
// Search for a place. The simulator offers its sample places instead of the map picker.
export async function choose(): Promise<Place> {
  if (simulator) {
    const list = simulator.places.slice(0, 6)
    const { tapIndex } = await wx.showActionSheet({ itemList: list.map((p) => p.name) })
    return list[tapIndex]
  }
  const p = await wx.chooseLocation({})
  return { name: (p.name || p.address).slice(0, 120), latitude: p.latitude, longitude: p.longitude }
}
// Foreground ownership follows the visible driver page. Presence expires server-side after 60s.
export class DutyTracker {
  private last: Place | null = null
  private latest: Place | null = null
  private reportedAt = 0
  private generation = 0
  private timer?: number
  private moving = (p: WechatMiniprogram.OnLocationChangeListenerResult) => {
    this.latest = { latitude: p.latitude, longitude: p.longitude, name: '司机位置' }
  }
  async start(failed: (e: unknown) => void) {
    if (simulator || this.timer) return
    const generation = ++this.generation
    if (config.background)
      await wx
        .startLocationUpdateBackground({ type: 'gcj02' })
        .catch(() => wx.startLocationUpdate({ type: 'gcj02' }))
    else await wx.startLocationUpdate({ type: 'gcj02' })
    if (generation !== this.generation) {
      if (!this.timer) wx.stopLocationUpdate({})
      return
    }
    wx.onLocationChange(this.moving)
    const send = async () => {
      const p = this.latest || (await position(true))
      if (generation !== this.generation) return
      if (!this.last || distance(this.last, p) >= 30 || Date.now() - this.reportedAt >= 30000) {
        await request('report', { location: p })
        if (generation === this.generation) {
          this.last = p
          this.reportedAt = Date.now()
        }
      }
    }
    this.timer = setInterval(() => {
      send().catch(failed)
    }, 15000)
    await send()
  }
  get() {
    return this.latest || this.last
  }
  stop() {
    ++this.generation
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
      wx.offLocationChange(this.moving)
      wx.stopLocationUpdate({})
    }
    this.latest = null
    this.last = null
  }
}
