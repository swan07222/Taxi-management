// @ts-check
// 异常订单 and safety alerts: detours, long stops, fatigue, frequent cancels, fare changes, SOS.
// Also the staff decisions on an order: cancellation responsibility and closing a stuck trip.
const { pageOf } = require('../core/pagination')
const { requireValue, value, mask } = require('../core/policy')
const { redact, inScope, scoped } = require('../core/operations')
const { bumpDriver, bumpPassenger } = require('../core/counters')
const { computeFare, defaultFareRule, fareRuleInput } = require('../shared/fare')
const { driven, tripMeasure, risk } = require('../shared/areas')
const { noMaskedNumber } = require('../shared/records.cjs')
const { leaseMs, overdue } = require('../shared/contracts')

const kinds = ['detour', 'longStop', 'fatigue', 'frequentCancel', 'fareChange', 'sos', 'silent']

// Older alerts predate the reporter column. Never guess a callback party for unknown formats.
function reporterOf(row) {
  if (row.reporter) return row.reporter
  if (row.detail?.startsWith('司机发起紧急求助')) return 'driver'
  if (row.detail?.startsWith('乘客发起紧急求助')) return 'passenger'
  return ''
}
/**
 * @param {any} db @param {{ filter?: Record<string, any>, offset?: number, before?: {id:string,createdAt:number} }} input
 * @param {{ scope: string[] } | null} [role]
 */
async function alerts(db, { filter = {}, offset = 0, before }, role = null) {
  requireValue(filter && typeof filter === 'object')
  /** @type {Record<string, any>} */
  const query = {}
  if (filter.kind) {
    requireValue(kinds.includes(filter.kind))
    query.kind = filter.kind
  }
  if (filter.handled === 'open') query.handled = false
  else if (filter.handled === 'done') query.handled = true
  const { items: rows, more } = await pageOf(db, 'alerts', scoped(db, role, query), {
    offset,
    before,
    fields: [
      '_id',
      'createdAt',
      'kind',
      'orderId',
      'driverId',
      'detail',
      'reporter',
      'locationErased',
      'locationVersion',
      'areaId',
      'handled',
      'responseState',
      'responder',
      'respondedAt',
      'note',
    ],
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
      locationVersion: r.locationErased ? -1 : r.locationVersion || 0,
      unassigned: !r.areaId,
      responseState: r.handled ? 'resolved' : r.responseState || 'open',
      responder: r.responder || '',
      respondedAt: r.respondedAt || 0,
      handled: !!r.handled,
      note: redact(r.note || ''),
    })),
    more,
  }
}

async function handleAlert(tx, input, admin, role) {
  const row = await tx.read('alerts', value(input.id, 100))
  requireValue(row && !row.handled, '提醒不存在或已处理')
  inScope(role, row.areaId, row.zoneId)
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
  inScope(role, order.areaId, order.zoneId)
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

// Minutes since the driver of a running trip last reported, or null while reports are fresh.
async function silentMinutes(db, order, now) {
  if (order?.status !== 'riding' || !order.driverId) return null
  const live = await db.read('driverPresence', order.driverId)
  const last = Math.max(live?.lastSeenAt || 0, order.boardedAt || 0)
  return now - last >= leaseMs ? Math.floor((now - last) / 60000) : null
}
// A trip may be closed once it is overdue, or early once the driver has been silent long enough.
async function closable(db, order, now, silent = undefined) {
  if (order?.status !== 'riding') return false
  if (overdue(order, now)) return true
  // The detail view supplies its reading, including null for fresh reports.
  // Closing the trip always reads again inside the write transaction.
  if (silent === undefined) silent = await silentMinutes(db, order, now)
  return silent !== null && silent >= risk.closeSilentMinutes
}
// Bill through the last report using the booking's saved fare rule where available.
async function closeTrip(tx, input, admin, role) {
  requireValue(admin.canResolveOrders === true, '没有处理异常订单的权限')
  const order = await tx.read('orders', value(input.id, 100))
  const now = Date.now()
  requireValue(await closable(tx, order, now), '订单状态已变化，请刷新')
  inScope(role, order.areaId, order.zoneId)
  const reason = value(input.reason, 100)
  let rule = fareRuleInput(order.fareRule)
  if (!rule) {
    const settings = await tx.read('settings', 'default')
    rule = fareRuleInput(settings?.fare) || defaultFareRule
    // The city's overrides, then those of the key area inside it.
    for (const id of [order.areaId, order.zoneId]) {
      const area = id ? await tx.read('areas', id) : null
      rule = (area?.fare && fareRuleInput({ ...rule, ...area.fare })) || rule
    }
  }
  const route = Array.isArray(order.route) ? order.route : []
  const last = route.length ? route[route.length - 1][2] : order.boardedAt
  const fare = computeFare(
    rule,
    tripMeasure(driven(order), order.boardedAt, last, order.arrivedAt),
    Array.isArray(order.adjustments) ? order.adjustments : [],
  )
  await tx.update('orders', order._id, {
    status: 'completed',
    completedAt: last,
    fare,
    notifyPending: false,
    // The masked number ends with the trip.
    ...noMaskedNumber,
  })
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
    privacyNumber: order.privacyUntil > Date.now() ? order.privacyNumber || '' : '',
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
