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
export type Status = 'pending' | 'accepted' | 'arrived' | 'riding' | 'completed' | 'cancelled' | 'expired'
export type DispatchPointKind =
  'free' | 'paused' | 'busy' | Exclude<Status, 'cancelled' | 'completed' | 'expired'>
export type Role = 'passenger' | 'driver'
// Grab: nearby drivers race for the call. Assign: the service offers it to one ranked driver at a time.
export type DispatchMode = 'grab' | 'assign'
export type EventName = 'accept' | 'arrive' | 'board' | 'complete' | 'cancel' | 'expire'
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
  boardedAt?: number
  completedAt?: number
  expiredAt?: number
  cancelledAt?: number
  cancelBy?: Role | 'admin'
  reason?: string
}
export const labels: Record<Status, string> = {
  pending: '等待接单',
  accepted: '司机已接单',
  arrived: '司机已到达',
  riding: '行程中',
  completed: '已完成',
  cancelled: '已取消',
  expired: '无人接单',
}
export const reasons = ['车辆故障', '无法联系乘客', '乘客要求取消', '道路无法通行']
// A driver who cancels for one of these before boarding hands the call back for another driver.
export const redispatchReasons = ['车辆故障', '道路无法通行']
// Reasons a passenger may give. 司机迟迟未到 is free when the driver did not get closer.
export const passengerCancelReasons = ['行程有变', '司机迟迟未到', '叫错地点', '其他原因']
export const passengerLateReason = '司机迟迟未到'
// 已到达 counts only within this distance of the pickup, so waiting fees cannot start early.
export const arriveRadius = 300
// Stable error codes shared by the cloud functions and the client. Branch on the code, never the text.
export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'INVALID'
  | 'TERMS_REQUIRED'
  | 'PHONE_REQUIRED'
  | 'DRIVER_REVOKED'
  | 'ORDER_TAKEN'
  | 'STATE_CHANGED'
  | 'OUT_OF_RANGE'
  | 'ACTIVE_ORDER'
  | 'RATE_LIMITED'
  | 'CODE_INVALID'
  | 'NOT_CONFIGURED'
  | 'PAPERS_EXPIRED'
  | 'OUT_OF_SERVICE'
  | 'NOT_ASSIGNED'
  // Masked numbers are configured but the provider could not bind one. Try again shortly.
  | 'CONTACT_UNAVAILABLE'
  | 'INTERNAL'
export function fail(message: string, code: ErrorCode = 'FORBIDDEN'): never {
  throw Object.assign(Error(message), { code, business: true as const })
}
// A Chinese mobile number (11 digits from 1), or the shared test number. The server decides
// whether the test number is enabled; its fixed SMS code is 123456.
const TEST_PHONE = '1234567890'
export function validPhone(phone: string) {
  return /^1\d{10}$/.test(phone) || phone === TEST_PHONE
}
// Precision five cells span 360/8192 degrees along both axes.
const base32 = '0123456789bcdefghjkmnpqrstuvwxyz'
const cellPrecision = 5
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
  // Bound the same spherical distance used for acceptance, including calls across a cell edge.
  const dLat = (radius / 6371000) * (180 / Math.PI)
  const edge = Math.min(89.99, Math.abs(p.latitude) + dLat)
  const dLng = dLat / Math.cos((edge * Math.PI) / 180)
  const step = 360 / 8192
  const first = Math.floor((p.longitude - dLng) / step)
  const last = Math.floor((p.longitude + dLng) / step)
  // Outside the operating latitudes fall back to polling instead of unbounded subscriptions.
  if (last - first > 9) return []
  const cells = new Set<string>()
  for (let x = first; x <= last; x++) {
    const longitude = (((x + 0.5) * step + 540) % 360) - 180
    for (let y = Math.floor((p.latitude - dLat) / step); y <= Math.floor((p.latitude + dLat) / step); y++)
      cells.add(cell({ latitude: (y + 0.5) * step, longitude }))
  }
  return [...cells].sort()
}
export function distance(a: Place, b: Place) {
  const r = Math.PI / 180
  const h =
    Math.sin(((a.latitude - b.latitude) * r) / 2) ** 2 +
    Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(((a.longitude - b.longitude) * r) / 2) ** 2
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
  return ['pending', 'accepted', 'arrived', 'riding'].includes(order.status)
}
export function dispatchRadius(metres: number) {
  return Number.isFinite(metres) && metres > 0 ? Math.min(2500, metres) : 0
}
export function eligible(
  driver: Pick<Driver, 'enabled' | 'online' | 'activeId' | 'place'>,
  pickup: Place,
  radius: number,
) {
  const limit = dispatchRadius(radius)
  return (
    driver.enabled &&
    driver.online &&
    !driver.activeId &&
    limit > 0 &&
    distance(driver.place, pickup) <= limit + 1e-7
  )
}
// A call belongs to a city and, inside one, possibly to a key area. A driver limited to either may
// take it; a driver without an area, or a call without one, is not limited.
export function serves(driverArea: string | undefined, call: { areaId?: string; zoneId?: string }) {
  return !driverArea || !call.areaId || driverArea === call.areaId || driverArea === call.zoneId
}
// Both automatic and staff dispatch recheck the locked driver and presence before assigning.
export function canOffer(
  driver: {
    status: string
    online: boolean
    paused?: boolean
    dispatchEnabled?: boolean
    activeOrderId?: string
    boundOpenid?: string
    areaId?: string
  } | null,
  live: {
    online: boolean
    status: string
    lastSeenAt: number
    activeOrderId?: string
    location?: Place
  } | null,
  passenger: string,
  call: { areaId?: string; zoneId?: string },
  pickup: Place,
  radius: number,
  cutoff: number,
) {
  if (!driver?.boundOpenid || driver.boundOpenid === passenger || !serves(driver.areaId, call)) return false
  if (
    !live?.online ||
    live.status !== 'active' ||
    !live.location ||
    live.activeOrderId ||
    !(live.lastSeenAt >= cutoff)
  )
    return false
  return eligible(
    {
      enabled: driver.status === 'active' && driver.dispatchEnabled !== false,
      online: driver.online && !driver.paused,
      activeId: driver.activeOrderId || '',
      place: live.location,
    },
    pickup,
    radius,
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
  allowed: string[] = reasons,
): Order {
  const owner = actor === o.passenger
  const sameDriver = !!driver && !!o.driverId && driver.id === o.driverId && !owner
  const assigned = sameDriver && driver.activeId === o.id
  if (o.status === 'pending' && o.expiresAt <= now) return { ...o, status: 'expired', expiredAt: now }
  switch (event) {
    case 'accept':
      if (assigned && active(o)) return o
      if (o.status !== 'pending') fail('已被其他司机接单或订单已结束', 'ORDER_TAKEN')
      if (!driver || owner || !eligible(driver, o.pickup, radius))
        fail('当前无法接单，请检查接单状态和距离', 'OUT_OF_RANGE')
      return { ...o, status: 'accepted', driverId: driver.id, acceptedAt: now }
    case 'arrive':
      if (assigned && o.status === 'arrived') return o
      if (assigned && o.status === 'accepted') {
        if (!driver.place) fail('请更新司机定位', 'OUT_OF_RANGE')
        const away = distance(driver.place, o.pickup)
        if (away > arriveRadius)
          fail('距上车点还有约 ' + Math.round(away / 10) * 10 + ' 米，到达后再确认', 'OUT_OF_RANGE')
        return { ...o, status: 'arrived', arrivedAt: now }
      }
      break
    case 'board':
      if (assigned && o.status === 'riding') return o
      // The meter starts only after 已到达, so the drive to the pickup is never billed.
      if (assigned && o.status === 'arrived') return { ...o, status: 'riding', boardedAt: now }
      break
    case 'complete':
      if (sameDriver && o.status === 'completed') return o
      if (assigned && o.status === 'riding') return { ...o, status: 'completed', completedAt: now }
      break
    case 'cancel':
      if (
        o.status === 'cancelled' &&
        ((owner && o.cancelBy === 'passenger') ||
          (sameDriver && o.cancelBy === 'driver' && reason === o.reason))
      )
        return o
      if (o.status === 'riding' && (owner || assigned)) fail('行程中无法取消，请结束行程', 'STATE_CHANGED')
      if (active(o) && (owner || assigned)) {
        if (!owner && !allowed.includes(reason)) fail('请选择取消原因', 'INVALID')
        return {
          ...o,
          status: 'cancelled',
          cancelBy: owner ? 'passenger' : 'driver',
          reason: owner ? (passengerCancelReasons.includes(reason) ? reason : '乘客取消') : reason,
          cancelledAt: now,
        }
      }
      break
  }
  return fail('订单状态已变化，请刷新', 'STATE_CHANGED')
}
