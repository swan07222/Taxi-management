// @ts-check
// The metered part of a booking: boarding to drop-off. The driver's location reports build the
// route; the fare comes from the route, the time and the waiting time at the pickup.
const { computeFare } = require('./fare')
const { extend, trackMeters, risk, stoppedSince } = require('./areas')
const { raise } = require('./scores')

function measure(order, now) {
  const end = order.completedAt || now
  const startedAt = order.boardedAt || end
  return {
    meters: trackMeters(Array.isArray(order.route) ? order.route : []),
    seconds: Math.max(0, (end - startedAt) / 1000),
    waitSeconds:
      order.arrivedAt && order.boardedAt ? Math.max(0, (order.boardedAt - order.arrivedAt) / 1000) : 0,
    startedAt,
  }
}
function liveFare(order, rule, now) {
  if (order.fare && order.status === 'completed') return order.fare
  return computeFare(rule, measure(order, now), Array.isArray(order.adjustments) ? order.adjustments : [])
}
// Called from the driver's location report while a trip is running. The order row is locked.
async function record(repo, order, location, now) {
  if (order.status !== 'riding') return
  const route = Array.isArray(order.route) ? order.route : []
  const next = extend(route, location, now)
  const patch = {}
  if (next !== route) patch.route = next
  else if (
    stoppedSince(route, now) >= risk.longStopMinutes * 60000 &&
    (!order.stopAlertAt || order.stopAlertAt < route[route.length - 1][2])
  ) {
    patch.stopAlertAt = now
    await raise(repo, {
      kind: 'longStop',
      orderId: order.id,
      driverId: order.driverId,
      passengerOpenid: order.passenger,
      detail: '行程中停留超过 ' + risk.longStopMinutes + ' 分钟',
      createdAt: now,
    })
  }
  if (Object.keys(patch).length) await repo.update('orders', order.id, patch)
}
// At drop-off: freeze the fare and flag a route much longer than expected.
async function settle(repo, order, rule, adjustments, now) {
  const trip = measure({ ...order, completedAt: now }, now)
  const fare = computeFare(rule, trip, adjustments)
  const expected = order.estimateMeters
  if (
    expected > 0 &&
    trip.meters > expected * risk.detourFactor &&
    trip.meters - expected >= risk.detourMinMeters
  )
    await raise(repo, {
      kind: 'detour',
      orderId: order.id,
      driverId: order.driverId,
      passengerOpenid: order.passenger,
      detail:
        '实际里程 ' +
        (trip.meters / 1000).toFixed(1) +
        ' 公里，预估 ' +
        (expected / 1000).toFixed(1) +
        ' 公里',
      createdAt: now,
    })
  if (adjustments.length)
    await raise(repo, {
      kind: 'fareChange',
      orderId: order.id,
      driverId: order.driverId,
      passengerOpenid: order.passenger,
      detail: adjustments.map((a) => a.reason + ' ' + (a.amount / 100).toFixed(2) + ' 元').join('；'),
      createdAt: now,
    })
  return fare
}
// Continuous time on duty; one reminder per shift.
async function fatigue(repo, driver, now) {
  const since = driver.onlineSince
  if (!since || now - since < risk.fatigueMinutes * 60000) return false
  if (driver.fatigueAlertAt && driver.fatigueAlertAt >= since) return true
  await repo.update('drivers', driver._id, { fatigueAlertAt: now })
  await raise(repo, {
    kind: 'fatigue',
    driverId: driver._id,
    detail: '连续接单超过 ' + Math.round(risk.fatigueMinutes / 60) + ' 小时',
    createdAt: now,
  })
  return true
}
module.exports = { measure, liveFare, record, settle, fatigue }
