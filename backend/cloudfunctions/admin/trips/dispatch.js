// Read-only, bounded operational snapshot. Do not expose account IDs, names or phone numbers.
const { leaseMs } = require('../shared/contracts')
const limit = 99
function position(point) {
  const [longitude, latitude] = point?.coordinates || [point?.longitude, point?.latitude]
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 90 ||
    (!longitude && !latitude)
  )
    return null
  return { latitude, longitude }
}
function snapshot(drivers, orders, now) {
  /** @type {Array<{kind:import('../../../../shared/domain/dispatch').DispatchPointKind,label:string,time:number,paused?:boolean,longitude:number,latitude:number}>} */
  const points = []
  const disconnected = []
  let missing = 0
  for (const d of drivers.slice(0, limit)) {
    // Presence rows exist only while on duty; online is false during a break (暂停接单).
    if (d.status !== 'active' || !d.lastSeenAt) continue
    if (d.lastSeenAt < now - leaseMs) {
      if (d.lastSeenAt >= now - 600000) disconnected.push({ plate: d.plate, lastSeenAt: d.lastSeenAt })
      continue
    }
    const p = position(d.location)
    if (!p) {
      missing++
      continue
    }
    const kind = d.activeOrderId ? 'busy' : d.online ? 'free' : 'paused'
    points.push({ ...p, kind, paused: kind === 'paused', label: d.plate, time: d.lastSeenAt })
  }
  for (const order of orders.slice(0, limit)) {
    if (!['pending', 'accepted', 'arrived', 'riding'].includes(order.status)) continue
    if (order.status === 'pending' && !(order.expiresAt > now)) continue
    const p = position(order.pickup)
    if (!p) {
      missing++
      continue
    }
    points.push({ ...p, kind: order.status, label: order.pickupAddress, time: order.createdAt })
  }
  return { points, disconnected, missing, now, truncated: drivers.length > limit || orders.length > limit }
}
function viewport(db, bounds) {
  if (bounds === undefined) return null
  const { west, east, north, south } = bounds || {}
  require('../core/policy').requireValue(
    [west, east, north, south].every(Number.isFinite) &&
      west >= -180 &&
      east <= 180 &&
      west < east &&
      east - west < 180 &&
      south >= -90 &&
      north <= 90 &&
      south < north,
    '地图范围无效',
  )
  return db.command.within({ west, south, east, north })
}
/** @param {string[]} [scope] area ids of a limited staff role; empty means every area */
async function dispatch(db, now, bounds, scope = []) {
  const c = db.command
  const area = viewport(db, bounds)
  const calls = c.or([
    { status: 'pending', expiresAt: c.gt(now) },
    { status: 'accepted' },
    { status: 'arrived' },
    { status: 'riding' },
  ])
  const active = scope.length
    ? c.and([calls, c.or([{ areaId: c.in(scope) }, { zoneId: c.in(scope) }])])
    : calls
  const presence = {
    status: 'active',
    lastSeenAt: c.gte(now - 600000),
    ...(area ? { location: area } : {}),
  }
  const [drivers, orders] = await Promise.all([
    db.find('driverPresence', scope.length ? c.and([presence, db.scopedPresence(scope)]) : presence, {
      fields: ['_id', 'online', 'status', 'lastSeenAt', 'plate', 'location', 'activeOrderId'],
      sort: [['lastSeenAt', 'desc']],
      limit: limit + 1,
    }),
    activeOrders(),
  ])
  return snapshot(drivers, orders, now)
  function activeOrders() {
    return db.find('orders', area ? c.and([active, { pickup: area }]) : active, {
      fields: ['status', 'pickup', 'pickupAddress', 'createdAt', 'expiresAt'],
      sort: [['createdAt', 'desc']],
      limit: limit + 1,
    })
  }
}
module.exports = { dispatch, snapshot, viewport }
