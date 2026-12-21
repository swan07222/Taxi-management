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
// Further than this from every point of the planned road: plan again from here.
export const offRouteMeters = 300
export function offRoute(here: Place, route: { latitude: number; longitude: number }[]) {
  return !route.length || route.every((p) => distance(here, { ...p, name: '' }) > offRouteMeters)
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
// What the page does when a refresh fails. `outdated` means the driver moved while the request ran,
// so the error belongs to an older position and is ignored.
export type Failure =
  | { kind: 'reassigned' }
  | { kind: 'ignore' }
  | { kind: 'show'; retry: boolean; leave: '' | '/pages/entry/index' | '/pages/passenger/index' }
export function refreshFailure(
  code: string,
  state: { hasOrder: boolean; listening: boolean; outdated: boolean },
): Failure {
  if (state.hasOrder && code === 'FORBIDDEN') return { kind: 'reassigned' }
  if (state.listening && state.outdated) return { kind: 'ignore' }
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
