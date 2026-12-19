export interface Place {
  latitude: number
  longitude: number
  name: string
}
export interface Driver {
  id: string
  name: string
  phone: string
  plate: string
  model: string
  place: Place
  online: boolean
  enabled: boolean
  activeId: string
}
export type Status = 'pending' | 'accepted' | 'arrived' | 'completed' | 'cancelled' | 'expired'
export type Role = 'passenger' | 'driver'
export type EventName = 'accept' | 'arrive' | 'complete' | 'cancel' | 'expire'
export type Order = {
  id: string
  passenger: string
  pickup: Place
  destination: Place | null
  createdAt: number
  expiresAt: number
  status: Status
  driverId: string
  acceptedAt?: number
  arrivedAt?: number
  completedAt?: number
  expiredAt?: number
  cancelledAt?: number
  cancelBy?: Role
  reason?: string
}
export const labels: Record<Status, string> = {
  pending: '等待接单',
  accepted: '司机已接单',
  arrived: '司机已到达',
  completed: '已上车',
  cancelled: '已取消',
  expired: '无人接单',
}
export const reasons = ['车辆故障', '无法联系乘客', '乘客要求取消', '道路无法通行']
export function distance(a: Place, b: Place) {
  const r = Math.PI / 180
  const h =
    Math.sin(((a.latitude - b.latitude) * r) / 2) ** 2 +
    Math.cos(a.latitude * r) *
      Math.cos(b.latitude * r) *
      Math.sin(((a.longitude - b.longitude) * r) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
}
export function validPlace(p: Place) {
  return (
    p &&
    typeof p.name === 'string' &&
    p.name.trim().length > 0 &&
    p.name.length <= 120 &&
    Number.isFinite(p.latitude) &&
    Math.abs(p.latitude) <= 90 &&
    Number.isFinite(p.longitude) &&
    Math.abs(p.longitude) <= 180
  )
}
export function newOrder(
  id: string,
  passenger: string,
  pickup: Place,
  destination: Place | null,
  now: number,
  seconds: number,
): Order {
  if (!validPlace(pickup) || (destination !== null && !validPlace(destination)))
    throw Error('请选择有效的地点')
  return {
    id,
    passenger,
    pickup,
    destination,
    createdAt: now,
    expiresAt: now + seconds * 1000,
    status: 'pending',
    driverId: '',
  }
}
export function active(order: Pick<Order, 'status'>) {
  return ['pending', 'accepted', 'arrived'].includes(order.status)
}
export function eligible(driver: Driver, pickup: Place, radius: number) {
  return (
    driver.enabled &&
    driver.online &&
    !driver.activeId &&
    distance(driver.place, pickup) <= radius + 1e-7
  )
}
// Call with the order and account reservations locked in the same transaction.
export function change(
  o: Order,
  event: EventName,
  actor: string,
  driver: Driver | null,
  now: number,
  radius: number,
  reason = '',
): Order {
  const owner = actor === o.passenger
  const assigned = !!driver && driver.id === o.driverId && driver.activeId === o.id && !owner
  if (o.status === 'pending' && o.expiresAt <= now) return { ...o, status: 'expired', expiredAt: now }
  switch (event) {
    case 'accept':
      if (assigned && active(o)) return o
      if (o.status !== 'pending') throw Error('已被其他司机接单或订单已结束')
      if (!driver || owner || !eligible(driver, o.pickup, radius))
        throw Error('当前无法接单，请检查接单状态和距离')
      return { ...o, status: 'accepted', driverId: driver.id, acceptedAt: now }
    case 'arrive':
      if (assigned && o.status === 'accepted') return { ...o, status: 'arrived', arrivedAt: now }
      break
    case 'complete':
      if (assigned && o.status === 'arrived') return { ...o, status: 'completed', completedAt: now }
      break
    case 'cancel':
      if (active(o) && (owner || assigned)) {
        if (!owner && !reasons.includes(reason)) throw Error('请选择取消原因')
        return {
          ...o,
          status: 'cancelled',
          cancelBy: owner ? 'passenger' : 'driver',
          reason: owner ? '乘客取消' : reason,
          cancelledAt: now,
        }
      }
      break
  }
  throw Error('订单状态已变化，请刷新')
}
