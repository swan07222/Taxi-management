// Read-only, bounded operational snapshot. Do not expose account IDs, names or phone numbers.
const { leaseMs } = require('./contracts')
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
  const points = [],
    disconnected = []
  let missing = 0
  for (const d of drivers.slice(0, limit)) {
    if (!d.online || d.status !== 'active' || !d.lastSeenAt) continue
    if (d.lastSeenAt < now - leaseMs) {
      if (d.lastSeenAt >= now - 600000) disconnected.push({ plate: d.plate, lastSeenAt: d.lastSeenAt })
      continue
    }
    const p = position(d.location)
    if (!p) {
      missing++
      continue
    }
    points.push({ ...p, kind: d.activeOrderId ? 'busy' : 'free', label: d.plate, time: d.lastSeenAt })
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
  require('./policy').requireValue(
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
async function dispatch(db, now, bounds) {
  const c = db.command
  const area = viewport(db, bounds)
  const active = c.or([
    { status: 'pending', expiresAt: c.gt(now) },
    { status: 'accepted' },
    { status: 'arrived' },
    { status: 'riding' },
  ])
  const [drivers, orders] = await Promise.all([
    db.find(
      'driverPresence',
      {
        status: 'active',
        online: true,
        lastSeenAt: c.gte(now - 600000),
        ...(area ? { location: area } : {}),
      },
      {
        fields: ['online', 'status', 'lastSeenAt', 'plate', 'location', 'activeOrderId'],
        sort: [['lastSeenAt', 'desc']],
        limit: limit + 1,
      },
    ),
    db.find('orders', area ? c.and([active, { pickup: area }]) : active, {
      fields: ['status', 'pickup', 'pickupAddress', 'createdAt', 'expiresAt'],
      sort: [['createdAt', 'desc']],
      limit: limit + 1,
    }),
  ])
  return snapshot(drivers, orders, now)
}
module.exports = { dispatch, snapshot, viewport }
