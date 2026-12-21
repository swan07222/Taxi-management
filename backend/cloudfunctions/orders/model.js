// @ts-check
// The order row as the handlers see it, and the bookkeeping every path that ends a call shares.
// Depends only on the shared rules, so any handler can use it without a require cycle.
const { change } = require('./dispatch')
const { check } = require('./errors')

function place(p, name) {
  const [longitude, latitude] = p.coordinates || [p.longitude, p.latitude]
  return { latitude, longitude, name }
}
function decode(row) {
  check(row, '订单不存在或已结束', 'STATE_CHANGED')
  const {
    _id: id,
    passengerOpenid: passenger,
    pickup,
    pickupAddress,
    destination,
    destinationAddress,
    ...info
  } = row
  return {
    ...info,
    id,
    passenger,
    pickup: place(pickup, pickupAddress),
    destination: destination ? place(destination, destinationAddress) : null,
  }
}
function driverView(d, live) {
  return {
    id: d._id,
    enabled: d.status === 'active' && d.dispatchEnabled !== false,
    online: d.online === true && !d.paused,
    place: live?.location ? place(live.location, '司机位置') : null,
    activeId: d.activeOrderId || '',
  }
}
function result(o) {
  return { id: o.id, status: o.status, createdAt: o.createdAt, expiresAt: o.expiresAt }
}
const recent = (list, since) => (Array.isArray(list) ? list.filter((t) => t > since) : [])
// Release the passenger's and the driver's reservation of an order that is no longer active.
async function finish(repo, o) {
  const passenger = await repo.read('users', o.passenger)
  check(passenger?.activeOrderId === o.id, '乘客订单状态不一致', 'STATE_CHANGED')
  await repo.update('users', o.passenger, { activeOrderId: '' })
  if (o.driverId) {
    const driver = await repo.read('drivers', o.driverId)
    check(driver?.activeOrderId === o.id, '司机订单状态不一致', 'STATE_CHANGED')
    const live = await repo.read('driverPresence', o.driverId)
    await repo.update('drivers', o.driverId, { activeOrderId: '' })
    if (live) await repo.update('driverPresence', o.driverId, { activeOrderId: '' })
  }
}
async function expire(repo, order, now) {
  if (order.status !== 'pending' || order.expiresAt > now) return order
  const next = change(order, 'expire', '', null, now, 0)
  await repo.update('orders', order.id, { status: next.status, expiredAt: now })
  await repo.remove('offers', order.id)
  await finish(repo, order)
  return next
}
async function bookingSettings(repo) {
  const settings = await repo.read('settings', 'default')
  check(
    Number.isFinite(settings?.radiusMeters) && settings.radiusMeters > 0,
    '请检查叫车设置',
    'NOT_CONFIGURED',
  )
  return settings
}
module.exports = { place, decode, driverView, result, recent, finish, expire, bookingSettings }
