// Phone calls, navigation and emergency calls. The simulator never dials or opens navigation.
import { simulator } from './api'
import { address } from './location'
import type { Place } from '../shared/domain/dispatch'

function demo(what: string) {
  wx.showModal({ title: '演示模式', content: '演示模式不会' + what + '。', showCancel: false })
}
export function call(phone: string) {
  if (simulator) return demo('拨打电话')
  if (phone) wx.makePhoneCall({ phoneNumber: phone })
}
export function navigate(place: Place) {
  if (simulator) return demo('启动导航')
  wx.openLocation({ ...place, address: place.name, scale: 18 })
}
// The dialog remains usable while the optional address preview loads.
const sosWait = 3000
// Attempts to reach staff, with the wait before each retry.
const sosRetries = [1000, 2000]
export async function sosAddress() {
  let timer: number | undefined
  const p = await Promise.race([
    address().catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), sosWait) as unknown as number
    }),
  ])
  clearTimeout(timer)
  return p
    ? p.name === '当前位置'
      ? '经纬度 ' + p.longitude.toFixed(6) + '，' + p.latitude.toFixed(6)
      : p.name
    : '无法获取当前位置'
}
// Sends the alert, trying again twice with a growing pause. Resolves whether staff received it.
export async function alertStaff(send: () => Promise<unknown>, waits = sosRetries) {
  for (let attempt = 0; ; attempt++) {
    try {
      await send()
      return true
    } catch {
      if (attempt >= waits.length) return false
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]))
    }
  }
}
export type SosChoice = 'call' | 'notify'
// Only an explicit choice in the SOS dialog can send an alert or open the dialler.
export async function emergency(send: () => Promise<unknown>, choice: SosChoice) {
  if (choice !== 'call' && choice !== 'notify') return
  const sending = alertStaff(send)
  if (choice === 'call' && !simulator) wx.makePhoneCall({ phoneNumber: '110' })
  const received = await sending
  wx.showToast({
    title: simulator
      ? '演示模式，未通知平台或拨号'
      : received
        ? '平台已收到求助'
        : '未能通知平台，请直接拨打 110',
    icon: 'none',
    duration: 3000,
  })
}
