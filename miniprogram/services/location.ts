import { request, simulator } from './api'
import { config } from '../config'
import { Place, distance } from './dispatch'

export async function position(driver = false): Promise<Place> {
  if (simulator) return driver ? simulator.driverLocation() : simulator.places[0]
  const p = await wx.getLocation({ type: 'gcj02' })
  return { latitude: p.latitude, longitude: p.longitude, name: '当前位置' }
}
export async function address(): Promise<Place> {
  const p = await position()
  const info = await request('reverse', { location: p }).catch(() => ({ address: '' }))
  return { ...p, name: info.address || p.name }
}
export async function choose(): Promise<Place> {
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
export async function emergency() {
  const p = await address().catch(() => null)
  const text = p
    ? p.name === '当前位置'
      ? '经纬度：' + p.longitude.toFixed(6) + '，' + p.latitude.toFixed(6)
      : p.name
    : '无法获取当前位置'
  const res = await wx.showModal({
    title: '紧急求助',
    content: '当前位置：' + text + '。' + (simulator ? '演示模式不会拨号。' : '是否拨打 110？'),
    confirmText: simulator ? '知道了' : '拨打 110',
    showCancel: !simulator,
  })
  if (res.confirm && !simulator) wx.makePhoneCall({ phoneNumber: '110' })
}
