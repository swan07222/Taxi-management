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
export async function emergency() {
  const p = await address().catch(() => null)
  const where = p
    ? p.name === '当前位置'
      ? '经纬度 ' + p.longitude.toFixed(6) + '，' + p.latitude.toFixed(6)
      : p.name
    : '无法获取当前位置'
  const res = await wx.showModal({
    title: '紧急求助',
    content: '当前位置：' + where + (simulator ? '。演示模式不会拨号。' : '。是否拨打 110？'),
    confirmText: simulator ? '知道了' : '拨打 110',
    confirmColor: '#c4342b',
    showCancel: !simulator,
  })
  if (res.confirm && !simulator) wx.makePhoneCall({ phoneNumber: '110' })
}
