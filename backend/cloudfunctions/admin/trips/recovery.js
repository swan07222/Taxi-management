const { requireValue, value } = require('../core/policy')
const { inScope } = require('../core/operations')
const { overdue, reviewAfter, tripReviewAfter } = require('../shared/contracts')
function overdueQuery(c, now) {
  const cutoff = now - reviewAfter
  return c.or([
    { status: 'accepted', acceptedAt: c.lte(cutoff) },
    { status: 'arrived', arrivedAt: c.lte(cutoff) },
    { status: 'riding', boardedAt: c.lte(now - tripReviewAfter) },
  ])
}

// Called inside the same transaction as the administrator session check and audit insert.
async function resolvePickup(tx, admin, input, now, role = null) {
  requireValue(admin.canResolveOrders === true, '没有处理异常订单的权限')
  const reason = value(input.reason, 100)
  const id = value(input.id, 100)
  const order = await tx.read('orders', id)
  requireValue(
    order &&
      order.status !== 'riding' &&
      overdue(order, now) &&
      order.status === input.expectedStatus &&
      order.driverId &&
      order.passengerOpenid,
    '订单状态已变化，请刷新',
  )
  inScope(role, order.areaId, order.zoneId)
  const p = await tx.read('users', order.passengerOpenid)
  const d = await tx.read('drivers', order.driverId)
  const live = await tx.read('driverPresence', order.driverId)
  requireValue(p?.activeOrderId === id && d?.activeOrderId === id, '订单关联不一致，请核实')
  // The passenger's 叫车结果 notice, if they asked for one, goes out from the order timer.
  const notice = Array.isArray(order.subscriptions) && order.subscriptions.includes('closed')
  await tx.update('orders', id, {
    status: 'cancelled',
    cancelBy: 'admin',
    reason: '平台已结束本次叫车',
    cancelledAt: now,
    privacyNumber: null,
    privacyBinding: null,
    privacyUntil: null,
    notifyPending: notice,
    ...(notice ? { notifyEvent: 'closed', notifyAt: now, notifyAttempts: 0 } : {}),
  })
  await tx.update('users', order.passengerOpenid, { activeOrderId: '' })
  await tx.update('drivers', order.driverId, { activeOrderId: '' })
  if (live) await tx.update('driverPresence', order.driverId, { activeOrderId: '' })
  return '异常订单处理：' + reason
}
module.exports = { overdue, overdueQuery, resolvePickup }
