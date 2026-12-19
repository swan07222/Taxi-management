// @ts-check
// All repository calls in one invocation use the same transaction.
// No data from the simulator, client identity, price or clock is trusted.
const { change, active, newOrder, validPlace, distance, cell } = require('./dispatch')
const { check } = require('./errors')

// Abuse limits: one person must not be able to spam every nearby driver.
const CALLS_PER_HOUR = 6
const CANCEL_WINDOW = 30 * 60000
const CANCELS_PER_WINDOW = 3

function place(p, name) {
  const [longitude, latitude] = p.coordinates || [p.longitude, p.latitude]
  return { latitude, longitude, name }
}
function decode(row) {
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
function driverView(d, now) {
  return {
    id: d._id,
    enabled: d.status === 'active',
    online: d.online === true && d.lastSeenAt >= now - 60000,
    place: d.location ? place(d.location, '司机位置') : null,
    activeId: d.activeOrderId || '',
  }
}
function result(o) {
  return { id: o.id, status: o.status, createdAt: o.createdAt, expiresAt: o.expiresAt }
}
const recent = (list, since) => (Array.isArray(list) ? list.filter((t) => t > since) : [])
async function finish(repo, o) {
  const passenger = await repo.read('users', o.passenger)
  check(passenger.activeOrderId === o.id, '乘客订单状态不一致', 'STATE_CHANGED')
  await repo.update('users', o.passenger, { activeOrderId: '' })
  if (o.driverId) {
    const driver = await repo.read('drivers', o.driverId)
    check(driver.activeOrderId === o.id, '司机订单状态不一致', 'STATE_CHANGED')
    await repo.update('drivers', o.driverId, { activeOrderId: '' })
  }
}
// The offer feed holds only a grid cell and times: no address, phone or identity.
async function withdraw(repo, id) {
  await repo.remove('offers', id)
}
async function expire(repo, order, now) {
  if (order.status !== 'pending' || order.expiresAt > now) return order
  const next = change(order, 'expire', '', null, now, 0)
  await repo.update('orders', order.id, { status: next.status, expiredAt: now })
  await withdraw(repo, order.id)
  await finish(repo, order)
  return next
}
async function create(repo, uid, user, input, now, timeout) {
  const { requestId, pickup, destination = null } = input
  check(
    typeof requestId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(requestId),
    '请求编号无效',
    'INVALID',
  )
  if (user.lastRequestId === requestId) {
    const previous = decode(await repo.read('orders', user.lastOrderId))
    return result(await expire(repo, previous, now))
  }
  if (user.activeOrderId) {
    const current = decode(await repo.read('orders', user.activeOrderId))
    check(!active(await expire(repo, current, now)), '已有进行中的叫车', 'ACTIVE_ORDER')
  }
  if (user.driverId) {
    const driver = await repo.read('drivers', user.driverId)
    check(driver && !driver.activeOrderId && !driver.online, '请先停止接单', 'ACTIVE_ORDER')
  }
  check(
    validPlace(pickup) && (destination === null || validPlace(destination)),
    '请选择有效的地点',
    'INVALID',
  )
  const calls = recent(user.calls, now - 3600000)
  check(calls.length < CALLS_PER_HOUR, '叫车过于频繁，请稍后再试', 'RATE_LIMITED')
  const cancels = recent(user.cancels, now - CANCEL_WINDOW)
  check(
    cancels.length < CANCELS_PER_WINDOW,
    '取消次数过多，请 30 分钟后再叫车',
    'RATE_LIMITED',
  )
  const order = newOrder('', uid, pickup, destination, now, timeout)
  const row = {
    passengerOpenid: uid,
    passengerPhone: user.phone,
    subscribed: input.subscribed === true,
    pickup: repo.point(pickup),
    pickupAddress: pickup.name.trim(),
    status: order.status,
    driverId: '',
    createdAt: now,
    expiresAt: order.expiresAt,
  }
  if (destination) {
    row.destination = repo.point(destination)
    row.destinationAddress = destination.name.trim()
  }
  order.id = await repo.insert('orders', row)
  await repo.set('offers', order.id, { cell: cell(pickup), createdAt: now, expiresAt: order.expiresAt })
  await repo.update('users', uid, {
    activeOrderId: order.id,
    lastRequestId: requestId,
    lastOrderId: order.id,
    calls: [...calls, now],
  })
  return result(order)
}
async function handle(repo, uid, input, now) {
  const user = await repo.read('users', uid)
  check(user && user.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  check(user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
  const { action, id } = input
  const settings = await repo.read('settings', 'default')
  const { radiusMeters, orderTimeoutSeconds } = settings || {}
  check(
    Number.isFinite(radiusMeters) &&
      radiusMeters > 0 &&
      Number.isInteger(orderTimeoutSeconds) &&
      orderTimeoutSeconds > 0,
    '请检查叫车设置',
    'NOT_CONFIGURED',
  )
  if (action === 'create') return create(repo, uid, user, input, now, orderTimeoutSeconds)
  check(
    ['get', 'accept', 'arrive', 'complete', 'cancel'].includes(action) &&
      typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 100,
    '参数不正确',
    'INVALID',
  )
  const o = decode(await repo.read('orders', id))
  const owner = o.passenger === uid
  let driver = null
  if (!owner) {
    check(user.role === 'driver' && user.driverId)
    const record = await repo.read('drivers', user.driverId)
    check(
      record && record.boundOpenid === uid && record.status === 'active' && record.phone === user.phone,
      '接单资格已变更，请重新登录',
      'DRIVER_REVOKED',
    )
    driver = driverView(record, now)
    check(action === 'accept' || o.driverId === driver.id)
    if (action === 'accept') {
      check(!user.activeOrderId && driver.place, '请先更新定位或结束当前订单', 'ACTIVE_ORDER')
    }
  }
  if (action === 'get') {
    const current = await expire(repo, o, now)
    /** @type {Record<string, any>} */
    const view = {
      ...result(current),
      pickup: current.pickup,
      destination: current.destination,
      reason: current.reason || '',
      cancelBy: current.cancelBy || '',
    }
    if (current.driverId && active(current)) {
      if (owner) {
        const d = await repo.read('drivers', current.driverId)
        view.driver = {
          name: d.name,
          phone: d.phone,
          plate: d.plate,
          model: d.vehicleModel,
          location: d.location ? place(d.location, '司机位置') : null,
        }
      } else view.phone = current.passengerPhone
    }
    return view
  }
  check(!owner || action === 'cancel')
  if (action === 'accept' && o.status === 'pending' && input.location && driver) {
    check(
      validPlace(input.location) && distance(driver.place, input.location) < 250,
      '请更新司机定位',
      'OUT_OF_RANGE',
    )
    driver.place = input.location
  }
  const next = change(o, action, uid, driver, now, radiusMeters, input.reason)
  if (next === o) return result(next)
  const changes = {}
  for (const field of [
    'status',
    'driverId',
    'acceptedAt',
    'arrivedAt',
    'completedAt',
    'cancelledAt',
    'expiredAt',
    'cancelBy',
    'reason',
  ]) {
    if (next[field] !== o[field]) changes[field] = next[field]
  }
  await repo.update('orders', id, changes)
  if (o.status === 'pending' && next.status !== 'pending') await withdraw(repo, id)
  if (!active(next)) await finish(repo, next)
  else if (action === 'accept' && driver) await repo.update('drivers', driver.id, { activeOrderId: id })
  if (owner && next.status === 'cancelled')
    await repo.update('users', uid, { cancels: [...recent(user.cancels, now - CANCEL_WINDOW), now] })
  if (action === 'accept' && next.status === 'accepted') return { ...result(next), notify: true }
  return result(next)
}
module.exports = { handle, check, place, decode, expire, CALLS_PER_HOUR, CANCELS_PER_WINDOW }
