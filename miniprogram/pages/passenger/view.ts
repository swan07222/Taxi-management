// Pure presenter: turns passenger state into what the page shows. No wx calls here.
import { distance, Place } from '../../services/dispatch'
import type { Detail, Session } from '../../services/contract'
import { cameraBounds } from '../../services/map-view'
import { now } from '../../services/api'
import type { Phase } from './controller'

export function meters(n: number) {
  return n >= 1000 ? (n / 1000).toFixed(1) + ' 公里' : Math.round(n) + ' 米'
}
function mmss(s: number) {
  return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2)
}
export function waitingTimes(order: Detail) {
  const left = Math.max(0, Math.ceil((order.expiresAt - now()) / 1000))
  const total = Math.max(1, (order.expiresAt - order.createdAt) / 1000)
  // Share of the waiting window still open, for the progress bar.
  const progress = Math.min(100, Math.round((left / total) * 100))
  return { remaining: mmss(left), progress, checking: left === 0 }
}
const titles: Record<Phase, string> = {
  idle: '',
  calling: '等待司机接单',
  matched: '司机正在赶来',
  arrived: '司机已到达上车点',
  done: '已上车，祝您一路顺风',
  closed: '',
}
export function present(input: {
  session: Session
  phase: Phase
  order: Detail | null
  pickup: Place | null
  destination: Place | null
  available: number | null
  resolving: boolean
  locationOff: boolean
  recent: Place[]
}) {
  const { session, phase, order, pickup, destination, available, resolving } = input
  const d = phase === 'matched' || phase === 'arrived' ? order?.driver : undefined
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
        : order?.cancelBy === 'admin'
          ? '平台已结束本次叫车'
          : order?.cancelBy === 'driver'
            ? '司机取消了订单'
            : '已取消叫车'
  return {
    phase,
    title,
    blocked: session.blocked,
    announcement: phase === 'idle' ? session.announcement : '',
    pickup: resolving ? '正在获取地址…' : pickup?.name || '',
    destination: destination?.name || '',
    resolving,
    nearby:
      available === null
        ? ''
        : available
          ? '附近 ' + meters(session.radius) + '内有 ' + available + ' 辆空车'
          : '附近暂无空车，仍可叫车',
    available,
    ...(order && phase === 'calling' ? waitingTimes(order) : {}),
    plate: d?.plate || '',
    driverName: d?.name || '',
    model: d?.model || '',
    away: d?.location && start && phase === 'matched' ? meters(distance(d.location, start)) : '',
    expired: order?.status === 'expired',
    locationOff: input.locationOff && !pickup && phase === 'idle',
    recent: phase === 'idle' && !destination ? input.recent.map((p) => p.name) : [],
    step: phase === 'matched' ? 0 : phase === 'arrived' ? 1 : 2,
    reason: order?.reason && order.cancelBy === 'driver' ? order.reason : '',
    markers,
    points: start && d?.location ? cameraBounds(start, d.location) : [],
  }
}
