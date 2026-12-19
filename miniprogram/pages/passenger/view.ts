// Pure presenter: turns passenger state into what the page shows. No wx calls here.
import { distance, Place } from '../../services/dispatch'
import type { Detail, Session } from '../../services/contract'
import { now } from '../../services/api'
import type { Phase } from './controller'

export function meters(n: number) {
  return n >= 1000 ? (n / 1000).toFixed(1) + ' 公里' : Math.round(n) + ' 米'
}
// Rough city estimate: about 400 m a minute, roads about 1.4x the straight line.
export function eta(straight: number) {
  return Math.max(1, Math.round((straight * 1.4) / 400))
}
export function clock(then: number) {
  const s = Math.max(0, Math.floor((now() - then) / 1000))
  return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2)
}
const titles: Record<Phase, string> = {
  idle: '',
  calling: '正在呼叫附近出租车',
  matched: '司机正在赶来',
  arrived: '司机已到达上车点',
  done: '您已上车，祝您一路顺风',
  closed: '',
}
export function present(input: {
  session: Session
  phase: Phase
  order: Detail | null
  pickup: Place | null
  destination: Place | null
  available: number
  resolving: boolean
  notified: number
  locationOff: boolean
  recent: Place[]
}) {
  const { session, phase, order, pickup, destination, available, resolving, notified } = input
  const d = order?.driver
  const start = order?.pickup || pickup
  const markers: Record<string, unknown>[] = []
  if (phase !== 'idle' && start)
    markers.push({ id: 1, ...start, iconPath: '/assets/pickup.png', width: 32, height: 40 })
  if (d?.location)
    markers.push({ id: 2, ...d.location, iconPath: '/assets/driver.png', width: 34, height: 34 })
  let title = titles[phase]
  if (phase === 'closed')
    title =
      order?.status === 'expired'
        ? '暂时无人接单'
        : order?.cancelBy === 'driver'
          ? '司机取消了订单'
          : '已取消叫车'
  return {
    phase,
    title,
    blocked: session.blocked,
    canDrive: !!session.driver,
    announcement: phase === 'idle' ? session.announcement : '',
    pickup: resolving ? '正在获取地址…' : pickup?.name || '',
    destination: destination?.name || '',
    nearby: available
      ? '附近 ' + meters(session.radius) + '内有 ' + available + ' 辆空车'
      : '附近暂无空车，仍可叫车',
    available,
    elapsed: order && phase === 'calling' ? clock(order.createdAt) : '',
    plate: d?.plate || '',
    driverName: d?.name || '',
    model: d?.model || '',
    away: d?.location && start && phase === 'matched' ? meters(distance(d.location, start)) : '',
    eta:
      d?.location && start && phase === 'matched'
        ? '约 ' + eta(distance(d.location, start)) + ' 分钟到达'
        : '',
    notified: notified
      ? '已通知附近 ' + notified + ' 位司机'
      : '附近暂无空车，有司机上线会立即收到您的叫车',
    locationOff: input.locationOff && !pickup && phase === 'idle',
    recent: phase === 'idle' && !destination ? input.recent.map((p) => p.name) : [],
    step: phase === 'matched' ? 0 : phase === 'arrived' ? 1 : 2,
    reason: order?.reason && order.cancelBy === 'driver' ? order.reason : '',
    markers,
    points: start && d?.location ? [start, d.location] : [],
  }
}
