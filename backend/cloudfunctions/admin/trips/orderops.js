// @ts-check
// Staff dispatch tools (实时调度): offer a waiting call to one driver, give it more time, or take
// an accepted call back from a driver who is not coming and offer it again.
const { requireValue, value } = require('../core/policy')
const { inScope } = require('../core/operations')
const { leaseMs } = require('../shared/contracts')
const { expiryState } = require('../shared/documents')
const { canOffer, cell, dispatchRadius } = require('../shared/dispatch')
const { place, waitAgain } = require('../shared/records.cjs')
const { bumpDriver } = require('../core/counters')

// A staff offer waits this long unless the area's 指派 rules give another time.
const offerSeconds = 60
// The longest a staff member may stretch one call's wait from now.
const maxExtendMinutes = 15

const pointOf = (point) => place(point || {}, '')
const waiting = (order, now) => order?.status === 'pending' && order.expiresAt > now

/** Whether these tools apply to the order now; used by orderDetail. */
function dispatchFlags(order, now, permissions) {
  const allowed = permissions.includes('dispatch')
  return {
    canAssign: allowed && waiting(order, now),
    canExtend: allowed && waiting(order, now),
    canRequeue: allowed && (order.status === 'accepted' || order.status === 'arrived'),
  }
}

// On-duty, free drivers near the pickup, nearest first.
async function assignCandidates(db, { id }, role) {
  const order = await db.read('orders', value(id, 100))
  const now = Date.now()
  requireValue(waiting(order, now), '订单已不在等待中')
  inScope(role, order.areaId, order.zoneId)
  const settings = await db.read('settings', 'default')
  const radius = dispatchRadius(settings?.radiusMeters)
  if (!radius) return []
  const eligible = await db.candidates(
    pointOf(order.pickup),
    radius,
    now - leaseMs,
    [],
    order.passengerOpenid,
    now,
    order.areaId || '',
    order._id,
    order.zoneId || '',
  )
  return eligible
    .slice(0, 10)
    .map(({ _id, name, plate, meters }) => ({ _id, name, plate, meters: Math.round(meters) }))
}

async function assignOrder(tx, input, _admin, role) {
  const order = await tx.read('orders', value(input.id, 100))
  const now = Date.now()
  requireValue(waiting(order, now), '订单已不在等待中，请刷新')
  inScope(role, order.areaId, order.zoneId)
  const driverId = value(input.driverId, 100)
  const d = await tx.read('drivers', driverId)
  const settings = await tx.read('settings', 'default')
  const live = await tx.read('driverPresence', driverId)
  requireValue(
    canOffer(
      d,
      live && { ...live, location: pointOf(live.location) },
      order.passengerOpenid,
      order,
      pointOf(order.pickup),
      settings?.radiusMeters,
      now - leaseMs,
    ) &&
      !expiryState(d.expiry, now).expired.length &&
      !(await tx.read('declines', order._id + ':' + driverId)) &&
      !(await tx.read('driverBlocks', order.passengerOpenid + ':' + driverId)),
    '该司机当前不能接单，请刷新后重选',
  )
  const held = await tx.find(
    'orders',
    { status: 'pending', assignedTo: driverId, assignedUntil: tx.command.gt(now) },
    { fields: ['_id'], limit: 2 },
  )
  requireValue(
    held.every((row) => row._id === order._id),
    '该司机正在处理另一单派单',
  )
  const zone = order.zoneId ? await tx.read('areas', order.zoneId) : null
  const area = order.areaId ? await tx.read('areas', order.areaId) : null
  const rules = [zone, area, settings].map((at) => at?.dispatch?.assignSeconds)
  const seconds = Number(rules.find(Boolean)) || offerSeconds
  const tried = Array.isArray(order.assignTried) ? order.assignTried : []
  await tx.update('orders', order._id, {
    assignedTo: driverId,
    // The orders service messages the driver: this one has no message permission for calls.
    alertsChecked: false,
    assignedUntil: Math.min(order.expiresAt, now + seconds * 1000),
    assignTried: [...tried.filter((t) => t !== driverId), driverId],
    assignCheckedAt: now,
  })
  await bumpDriver(tx, driverId, (s) => s.assigned++, now)
  return '指派给 ' + d.name + ' · ' + d.plate
}

async function extendOrder(tx, input, _admin, role) {
  const order = await tx.read('orders', value(input.id, 100))
  const now = Date.now()
  requireValue(waiting(order, now), '订单已不在等待中，请刷新')
  inScope(role, order.areaId, order.zoneId)
  const minutes = input.minutes
  requireValue(
    Number.isInteger(minutes) && minutes >= 1 && minutes <= maxExtendMinutes,
    '可延长 1 至 ' + maxExtendMinutes + ' 分钟',
  )
  const expiresAt = Math.min(order.expiresAt + minutes * 60000, now + maxExtendMinutes * 60000)
  requireValue(expiresAt > order.expiresAt, '等待时间已达上限')
  await tx.update('orders', order._id, { expiresAt })
  if (await tx.read('offers', order._id)) await tx.update('offers', order._id, { expiresAt })
  return '延长等待至 ' + new Date(expiresAt + 28800000).toISOString().slice(11, 16)
}

// 改派: the driver keeps no claim on the call and is never offered it again. The passenger keeps
// the booking and a fresh wait starts. Nobody is blamed here; staff judge fault separately.
async function requeueOrder(tx, input, _admin, role) {
  const order = await tx.read('orders', value(input.id, 100))
  requireValue(
    order && (order.status === 'accepted' || order.status === 'arrived') && order.driverId,
    '订单状态已变化，请刷新',
  )
  inScope(role, order.areaId, order.zoneId)
  const expected = input.assignment
  requireValue(
    expected &&
      expected.driverId === order.driverId &&
      expected.acceptedAt === order.acceptedAt &&
      expected.redispatches === (order.redispatches || 0),
    '接单司机已变化，请刷新后再操作',
  )
  const reason = value(input.reason, 60)
  const now = Date.now()
  const driverId = order.driverId
  const d = await tx.read('drivers', driverId)
  const p = await tx.read('users', order.passengerOpenid)
  requireValue(d?.activeOrderId === order._id && p?.activeOrderId === order._id, '订单关联不一致，请核实')
  const settings = await tx.read('settings', 'default')
  const timeout = Number(settings?.orderTimeoutSeconds) > 0 ? settings.orderTimeoutSeconds : 300
  const expiresAt = now + timeout * 1000
  await tx.update('orders', order._id, {
    ...waitAgain(order, driverId, expiresAt, now),
    // Due at once: the order timer offers it again in 指派 areas.
    assignCheckedAt: 0,
  })
  const pickup = pointOf(order.pickup)
  const offer = { cell: cell(pickup), createdAt: now, expiresAt }
  if (await tx.read('offers', order._id)) await tx.update('offers', order._id, offer)
  else await tx.set('offers', order._id, offer)
  // Insert-only: staff may add a declines row and mark an existing one, but never replace it.
  const key = order._id + ':' + driverId
  const added = await tx.add('declines', key, {
    orderId: order._id,
    driverId,
    reason: '客服改派',
    assigned: false,
    redispatch: true,
    createdAt: now,
  })
  if (!added) await tx.update('declines', key, { redispatch: true })
  await tx.update('drivers', driverId, { activeOrderId: '' })
  if (await tx.read('driverPresence', driverId))
    await tx.update('driverPresence', driverId, { activeOrderId: '' })
  return '改派（原司机 ' + d.name + '）：' + reason
}

module.exports = { assignCandidates, assignOrder, extendOrder, requeueOrder, dispatchFlags }
