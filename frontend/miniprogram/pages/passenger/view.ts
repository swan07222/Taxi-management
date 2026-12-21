// Pure presenter: turns passenger state into what the page shows. No wx calls here.
import { distance, Place } from '../../shared/domain/dispatch'
import type { Detail, Session, Spot } from '../../shared/contracts/orders'
import { yuan } from '../../shared/domain/fare'
import { cameraBounds } from '../../services/map-view'
import { now } from '../../services/api'
import { hasAssignedDriver, type Phase } from './rules'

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
// What cancelling costs right now: free within the window after acceptance, otherwise it may count.
export function cancelNotice(order: Detail | null, at: number) {
  if (!order || order.status === 'pending') return '取消后需要重新叫车。'
  const left = order.freeCancelUntil ? Math.ceil((order.freeCancelUntil - at) / 1000) : 0
  return left > 0
    ? '免费取消剩余 ' + mmss(left) + '。取消后，司机将无法继续接您。'
    : '现在取消可能计入你的取消记录。'
}
// The driver of a finished trip stays reachable for a while, for lost items.
export function canContact(order: Detail | null, at: number) {
  return order?.status === 'completed' && !!order.contactUntil && at < order.contactUntil
}
const titles: Record<Phase, string> = {
  idle: '',
  calling: '等待司机接单',
  matched: '司机正在赶来',
  arrived: '司机已到达上车点',
  riding: '行程中，祝您一路顺风',
  done: '行程已结束',
  closed: '',
}
export function present(input: {
  session: Session
  pickupAnnouncement?: string
  phase: Phase
  order: Detail | null
  pickup: Place | null
  destination: Place | null
  available: number | null
  resolving: boolean
  locationFailure: 'denied' | 'unavailable' | null
  recent: Place[]
  spots?: Spot[]
}) {
  const { session, phase, order, pickup, destination, available, resolving } = input
  const d = hasAssignedDriver(phase) ? order?.driver : undefined
  const trip = order?.trip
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
    ...(session.options
      ? { ratingTags: session.options.ratingTags, complaintCategories: session.options.complaintCategories }
      : {}),
    blocked: session.blocked,
    announcement: phase === 'idle' ? (input.pickupAnnouncement ?? session.announcement) : '',
    pickup: resolving ? '正在定位上车点…' : pickup?.name || '',
    destination: destination?.name || '',
    resolving,
    nearby:
      available === null
        ? ''
        : available
          ? '附近 ' + meters(session.radius) + '内有 ' + available + ' 辆空车'
          : '附近暂无空车，仍可叫车',
    available,
    searchRadius: phase === 'calling' && session.radius > 0 ? meters(session.radius) : '',
    ...(order && phase === 'calling' ? waitingTimes(order) : {}),
    plate: d?.plate || '',
    driverName: d?.name || '',
    model: d?.model || '',
    away: d?.location && start && phase === 'matched' ? meters(distance(d.location, start)) : '',
    expired: order?.status === 'expired',
    locationOff: !!input.locationFailure && !pickup && phase === 'idle',
    locationDenied: input.locationFailure === 'denied' && !pickup && phase === 'idle',
    recent: phase === 'idle' && !destination ? input.recent.map((p) => p.name) : [],
    step: phase === 'matched' ? 0 : phase === 'arrived' ? 1 : 2,
    spots: phase === 'idle' ? (input.spots || []).map((p) => p.name) : [],
    estimate:
      order?.estimate && !trip
        ? '预计 ' + meters(order.estimate.meters) + '，约 ' + yuan(order.estimate.fare) + ' 元'
        : '',
    trip: trip
      ? {
          distance: meters(trip.meters),
          minutes: Math.max(1, Math.round(trip.seconds / 60)) + ' 分钟',
          fare: yuan(trip.fare.total),
          lines: trip.fare.lines.map((l) => ({ label: l.label, amount: yuan(l.amount) })),
        }
      : null,
    driverScore: d?.rating ? d.rating.toFixed(1) + ' 分' : '',
    rated: !!order?.rated,
    complained: !!order?.complained,
    canShare: hasAssignedDriver(phase),
    redispatched: phase === 'calling' && !!order?.redispatched,
    canContact: phase === 'done' && canContact(order, now()),
    reason: order?.reason && order.cancelBy === 'driver' ? order.reason : '',
    markers,
    points: start && d?.location ? cameraBounds(start, d.location) : [],
  }
}
