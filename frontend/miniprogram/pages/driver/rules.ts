// Pure decisions of the driver page, kept apart from timers, storage and requests so they can be
// tested on their own. The controller owns the state; these functions only read it.
import { active, distance } from '../../shared/domain/dispatch'
import type { Detail, Offer } from '../../shared/contracts/orders'
import type { Place } from '../../shared/domain/dispatch'

export type Phase = 'offline' | 'listening' | 'paused' | 'enRoute' | 'waiting' | 'riding'

export function phaseOf(order: Detail | null, online: boolean, paused: boolean): Phase {
  if (order && active(order))
    return order.status === 'riding' ? 'riding' : order.status === 'arrived' ? 'waiting' : 'enRoute'
  if (!online) return 'offline'
  return paused ? 'paused' : 'listening'
}
// What the driver is told when the trip they were working on is no longer active.
export function endedNotice(order: Pick<Detail, 'status' | 'cancelBy'>) {
  if (order.cancelBy === 'admin') return '平台已结束本次叫车'
  return order.status === 'cancelled' ? '乘客已取消叫车' : '订单已结束'
}
// Further than this from the planned road: plan again from here.
export const offRouteMeters = 300
type Point = { latitude: number; longitude: number }
// The closest place on the stretch from a to b. Points on a straight road can be kilometres apart,
// so the road between them counts too. Flat geometry is accurate enough at this scale.
function nearest(here: Point, a: Point, b: Point): Point {
  const shrink = Math.cos((here.latitude * Math.PI) / 180)
  const x = (b.longitude - a.longitude) * shrink
  const y = b.latitude - a.latitude
  const length = x * x + y * y
  const along = (here.longitude - a.longitude) * shrink * x + (here.latitude - a.latitude) * y
  const share = length ? Math.min(1, Math.max(0, along / length)) : 0
  return {
    latitude: a.latitude + y * share,
    longitude: a.longitude + (b.longitude - a.longitude) * share,
  }
}
export function offRoute(here: Place, route: Point[]) {
  return route.every(
    (p, i) => distance(here, { ...nearest(here, route[i - 1] || p, p), name: '' }) > offRouteMeters,
  )
}
// Offers still open at `at`. Never ring for a call that expired before the list arrived.
export function deadline(o: Offer) {
  return Math.min(o.expiresAt, o.assignedUntil ?? o.expiresAt)
}
export function openOffers(offers: Offer[], at: number) {
  return offers.filter((o) => deadline(o) > at)
}
// A break this long restarts the fatigue reminder's shift clock.
export const restMinutes = 20
export function restedSince(pausedAt: number, now: number) {
  return now - (pausedAt || 0) >= restMinutes * 60000
}
// The hint above the cancel reasons names only the reasons that really hand the call back.
export function cancelHint(options: string[], handBack: string[]) {
  const named = handBack.filter((r) => options.includes(r))
  return (
    '请选择原因，取消后将通知乘客。' + (named.length ? named.join('或') + '时，这单会转给其他司机。' : '')
  )
}
// What the page does when a refresh fails. `outdated` means the driver moved while the request ran,
// so the error belongs to an older position and is ignored.
// `papers` means a paper expired during the shift; `moving` means the server's last stored position
// lags the live one (a fast car between reports), so the offers are kept and asked for again shortly.
export type Failure =
  | { kind: 'reassigned' }
  | { kind: 'ignore' }
  | { kind: 'papers' }
  | { kind: 'moving' }
  | { kind: 'show'; retry: boolean; leave: '' | '/pages/entry/index' | '/pages/passenger/index' }
export function refreshFailure(
  code: string,
  state: { hasOrder: boolean; listening: boolean; outdated: boolean },
): Failure {
  if (state.hasOrder && code === 'FORBIDDEN') return { kind: 'reassigned' }
  if (code === 'PAPERS_EXPIRED') return { kind: 'papers' }
  if (state.listening && state.outdated) return { kind: 'ignore' }
  if (state.listening && !state.hasOrder && code === 'OUT_OF_RANGE') return { kind: 'moving' }
  return {
    kind: 'show',
    retry: code === 'STATE_CHANGED',
    leave:
      code === 'TERMS_REQUIRED'
        ? '/pages/entry/index'
        : code === 'DRIVER_REVOKED'
          ? '/pages/passenger/index'
          : '',
  }
}
