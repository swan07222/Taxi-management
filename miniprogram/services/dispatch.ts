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
// Stable error codes shared by the cloud functions and the client. Branch on the code, never the text.
export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'INVALID'
  | 'PHONE_REQUIRED'
  | 'DRIVER_REVOKED'
  | 'ORDER_TAKEN'
  | 'STATE_CHANGED'
  | 'OUT_OF_RANGE'
  | 'ACTIVE_ORDER'
  | 'RATE_LIMITED'
  | 'CODE_INVALID'
  | 'NOT_CONFIGURED'
  | 'INTERNAL'
export interface BusinessError extends Error {
  code: ErrorCode
  business: true
}
export function fail(message: string, code: ErrorCode = 'FORBIDDEN'): never {
  throw Object.assign(Error(message), { code, business: true as const })
}
// A Chinese mobile number (11 digits from 1), or the shared test number. The server decides
// whether the test number is enabled; its fixed SMS code is 123456.
export const TEST_PHONE = '1234567890'
export function validPhone(phone: string) {
  return /^1\d{10}$/.test(phone) || phone === TEST_PHONE
}
// Geohash cells for the live offer feed. Precision 4 is about 39 km x 20 km, so a 2.5 km
// circle touches at most four cells and a driver keeps one to four equality watches open.
const base32 = '0123456789bcdefghjkmnpqrstuvwxyz'
export const cellPrecision = 4
export function cell(p: Pick<Place, 'latitude' | 'longitude'>, precision = cellPrecision) {
  let lat = [-90, 90],
    lng = [-180, 180],
    hash = '',
    bits = 0,
    value = 0,
    even = true
  while (hash.length < precision) {
    const range = even ? lng : lat
    const v = even ? p.longitude : p.latitude
    const mid = (range[0] + range[1]) / 2
    value = value * 2 + (v >= mid ? 1 : 0)
    if (v >= mid) range[0] = mid
    else range[1] = mid
    even = !even
    if (++bits === 5) {
      hash += base32[value]
      bits = 0
      value = 0
    }
  }
  return hash
}
// Every cell that a circle of `radius` metres around p can touch.
export function cellsAround(p: Pick<Place, 'latitude' | 'longitude'>, radius: number) {
  const dLat = radius / 111320
  const dLng = radius / (111320 * Math.max(0.01, Math.cos((p.latitude * Math.PI) / 180)))
  const set = new Set<string>()
  for (const a of [-dLat, 0, dLat])
    for (const b of [-dLng, 0, dLng]) set.add(cell({ latitude: p.latitude + a, longitude: p.longitude + b }))
  return [...set].sort()
}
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
    fail('请选择有效的地点', 'INVALID')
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
      if (o.status !== 'pending') fail('已被其他司机接单或订单已结束', 'ORDER_TAKEN')
      if (!driver || owner || !eligible(driver, o.pickup, radius))
        fail('当前无法接单，请检查接单状态和距离', 'OUT_OF_RANGE')
      return { ...o, status: 'accepted', driverId: driver.id, acceptedAt: now }
    case 'arrive':
      if (assigned && o.status === 'accepted') return { ...o, status: 'arrived', arrivedAt: now }
      break
    case 'complete':
      if (assigned && o.status === 'arrived') return { ...o, status: 'completed', completedAt: now }
      break
    case 'cancel':
      if (active(o) && (owner || assigned)) {
        if (!owner && !reasons.includes(reason)) fail('请选择取消原因', 'INVALID')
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
  return fail('订单状态已变化，请刷新', 'STATE_CHANGED')
}
