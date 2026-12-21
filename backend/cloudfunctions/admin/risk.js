// @ts-check
// 异常订单 and safety alerts: detours, long stops, fatigue, frequent cancels, fare changes, SOS.
// Also the staff decisions on an order: cancellation responsibility and closing a stuck trip.
const { requireValue, value, mask } = require('./policy')
const { redact, inScope, scoped } = require('./operations')
const { bumpDriver, bumpPassenger } = require('./counters')
const { computeFare, defaultFareRule, fareRuleInput } = require('./fare')
const { trackMeters, maxSpeed, risk } = require('./areas')
const { leaseMs } = require('./contracts')
const { overdue } = require('./contracts')

const kinds = ['detour', 'longStop', 'fatigue', 'frequentCancel', 'fareChange', 'sos', 'silent']
const page = 20

// Older alerts predate the reporter column. Never guess a callback party for unknown formats.
function reporterOf(row) {
  if (row.reporter) return row.reporter
  if (row.detail?.startsWith('司机发起紧急求助')) return 'driver'
  if (row.detail?.startsWith('乘客发起紧急求助')) return 'passenger'
  return ''
}
/**
 * @param {any} db @param {{ filter?: Record<string, any>, offset?: number }} input
 * @param {{ scope: string[] } | null} [role]
 */
async function alerts(db, { filter = {}, offset = 0 }, role = null) {
  requireValue(filter && typeof filter === 'object' && Number.isSafeInteger(offset) && offset >= 0)
  /** @type {Record<string, any>} */
  const query = {}
  if (filter.kind) {
    requireValue(kinds.includes(filter.kind))
    query.kind = filter.kind
  }
  if (filter.handled === 'open') query.handled = false
  else if (filter.handled === 'done') query.handled = true
  const rows = await db.find('alerts', scoped(db, role, query), {
    sort: [
      ['createdAt', 'desc'],
      ['_id', 'desc'],
    ],
    limit: page,
    offset,
  })
  return {
    items: rows.map((r) => ({
      _id: r._id,
      createdAt: r.createdAt,
      kind: r.kind,
      orderId: r.orderId || '',
      driverId: r.driverId || '',
      detail: r.kind === 'sos' ? (r.detail || '').split('，位置 ')[0] : redact(r.detail),
      reporter: r.kind === 'sos' ? { driver: '司机', passenger: '乘客' }[reporterOf(r)] || '未知身份' : '',
      unassigned: !r.areaId,
      responseState: r.handled ? 'resolved' : r.responseState || 'open',
      responder: r.responder || '',
      respondedAt: r.respondedAt || 0,
      handled: !!r.handled,
      note: redact(r.note || ''),
    })),
    more: rows.length === page,
  }
}

async function handleAlert(tx, input, admin, role) {
  const row = await tx.read('alerts', value(input.id, 100))
  requireValue(row && !row.handled, '提醒不存在或已处理')
  inScope(role, row.areaId)
  const stage = input.stage
  requireValue(['claimed', 'investigating', 'escalated', 'resolved'].includes(stage))
  const claimed = stage === 'claimed'
  if (claimed) {
    requireValue(
      !row.handledBy ||
        (input.takeover === true && input.respondedAt === row.respondedAt) ||
        row.responseState === 'escalated',
      '已有人接手，请刷新',
    )
  } else requireValue(row.handledBy === admin._id && row.responseState !== 'escalated', '请先接手此提醒')
  const note = claimed && !input.takeover ? row.note || '' : redact(value(input.note, 100))
  const now = Date.now()
  await tx.update('alerts', row._id, {
    responseState: stage,
    responder: admin.username || admin._id,
    respondedAt: now,
    handledBy: admin._id,
    handled: stage === 'resolved',
    ...(stage === 'resolved' ? { handledAt: now } : {}),
    note,
  })
  return row.kind + ' ' + stage + ' ' + (claimed && !input.takeover ? '' : note)
}

/** Staff decide who was responsible for a cancellation. A driver fault counts in the service score. */
async function judgeFault(tx, input, admin, role) {
  const order = await tx.read('orders', value(input.id, 100))
  requireValue(order && order.status === 'cancelled', '只能判定已取消订单的责任')
  inScope(role, order.areaId)
  requireValue(['driver', 'passenger', 'platform', 'none'].includes(input.fault), '请选择责任方')
  const reason = value(input.reason, 100)
  const before = order.fault || 'none'
  if (before !== input.fault && order.driverId) {
    const at = order.cancelledAt || Date.now()
    if (before === 'driver')
      await bumpDriver(
        tx,
        order.driverId,
        (s) => {
          // Only this order's entry. It may have aged out of the last 100, and then nothing
          // else is removed.
          const i = s.cancels.lastIndexOf(at)
          if (i >= 0) s.cancels.splice(i, 1)
        },
        Date.now(),
      )
    if (input.fault === 'driver')
      await bumpDriver(tx, order.driverId, (s) => (s.cancels = [...s.cancels, at].slice(-100)), Date.now())
  }
  await tx.update('orders', order._id, { fault: input.fault, faultBy: admin._id })
  return before + ' → ' + input.fault + '：' + reason
}

/**
 * End a trip left open for hours: the fare is metered up to the last recorded position, under the
 * rule saved with the booking (today's rule for older orders) and the same distance and speed cap as
 * a drop-off by the driver.
 */
// Minutes since the driver of a running trip last reported, or null while reports are fresh.
async function silentMinutes(db, order, now) {
  if (order?.status !== 'riding' || !order.driverId) return null
  const live = await db.read('driverPresence', order.driverId)
  const last = Math.max(live?.lastSeenAt || 0, order.boardedAt || 0)
  return now - last >= leaseMs ? Math.floor((now - last) / 60000) : null
}
// A trip may be closed once it is overdue, or early once the driver has been silent long enough.
async function closable(db, order, now) {
  if (order?.status !== 'riding') return false
  if (overdue(order, now)) return true
  const silent = await silentMinutes(db, order, now)
  return silent !== null && silent >= risk.closeSilentMinutes
}
async function closeTrip(tx, input, admin, role) {
  requireValue(admin.canResolveOrders === true, '没有处理异常订单的权限')
  const order = await tx.read('orders', value(input.id, 100))
  const now = Date.now()
  requireValue(await closable(tx, order, now), '订单状态已变化，请刷新')
  inScope(role, order.areaId)
  const reason = value(input.reason, 100)
  let rule = fareRuleInput(order.fareRule)
  if (!rule) {
    const settings = await tx.read('settings', 'default')
    const area = order.areaId ? await tx.read('areas', order.areaId) : null
    const base = fareRuleInput(settings?.fare) || defaultFareRule
    rule = (area?.fare && fareRuleInput({ ...base, ...area.fare })) || base
  }
  const route = Array.isArray(order.route) ? order.route : []
  const last = route.length ? route[route.length - 1][2] : order.boardedAt
  const seconds = Math.max(0, (last - order.boardedAt) / 1000)
  const driven = Number.isFinite(order.tripMeters) ? order.tripMeters : trackMeters(route)
  const fare = computeFare(
    rule,
    {
      // No car covers more than the riding time at the top plausible speed.
      meters: Math.round(Math.min(driven, seconds * maxSpeed)),
      seconds,
      waitSeconds: order.arrivedAt ? Math.max(0, (order.boardedAt - order.arrivedAt) / 1000) : 0,
      startedAt: order.boardedAt,
    },
    Array.isArray(order.adjustments) ? order.adjustments : [],
  )
  await tx.update('orders', order._id, { status: 'completed', completedAt: last, fare, notifyPending: false })
  if (order.passengerOpenid) await tx.update('users', order.passengerOpenid, { activeOrderId: '' })
  // Count it as a completed trip, as a drop-off by the driver would, so completion rates stay true.
  await bumpPassenger(tx, order.passengerOpenid, (s) => s.completed++)
  await bumpDriver(tx, order.driverId, (s) => s.completed++, now, { lastTripAt: last })
  if (order.driverId) {
    await tx.update('drivers', order.driverId, { activeOrderId: '' })
    if (await tx.read('driverPresence', order.driverId))
      await tx.update('driverPresence', order.driverId, { activeOrderId: '' })
  }
  return '结束超时行程（' + fare.total + ' 分）：' + reason
}

/** Trip details only staff with the sensitive permission see. Each view is audited by the caller. */
async function sensitive(db, order) {
  const recordings = db.find ? await db.find('recordings', { orderId: order._id }, { limit: 20 }) : []
  return {
    route: Array.isArray(order.route) ? order.route : [],
    contacts: (Array.isArray(order.contacts) ? order.contacts : []).map((c) => ({
      ...c,
      ...(c.phone ? { phone: mask(c.phone) } : {}),
    })),
    privacyNumber: order.privacyNumber || '',
    recordings: recordings.map((r) => ({
      callId: r.callId,
      url: r.url || '',
      seconds: r.seconds || 0,
      createdAt: r.createdAt,
    })),
  }
}

module.exports = {
  reporterOf,
  alerts,
  handleAlert,
  judgeFault,
  closeTrip,
  sensitive,
  silentMinutes,
  closable,
}
