// @ts-check
// The metered part of a booking: boarding to drop-off. The driver's location reports build the
// route; the fare comes from the distance driven, the time and the waiting time at the pickup.
const { computeFare, fareRuleInput, roadFactor } = require('../shared/fare')
const {
  appendLeg,
  trackMeters,
  driven,
  tripMeasure,
  risk,
  stoppedSince,
  plausible,
} = require('../shared/areas')
const { raise } = require('../core/scores')

const alertStaff = (repo, order, kind, detail, now) =>
  raise(repo, {
    kind,
    orderId: order.id,
    driverId: order.driverId,
    areaId: order.areaId,
    passengerOpenid: order.passenger,
    detail,
    createdAt: now,
  })
const routeOf = (order) => (Array.isArray(order.route) ? order.route : [])
// The fare rule the booking was made under; orders from before the snapshot use today's rule.
function ruleOf(order, current) {
  return fareRuleInput(order.fareRule) || current
}
function measure(order, now) {
  const end = order.completedAt || now
  return tripMeasure(driven(order), order.boardedAt || end, end, order.boardedAt && order.arrivedAt)
}
function liveFare(order, rule, now) {
  if (order.fare && order.status === 'completed') return order.fare
  return computeFare(
    ruleOf(order, rule),
    measure(order, now),
    Array.isArray(order.adjustments) ? order.adjustments : [],
  )
}
// The first report of a trip measures from the pickup, where boarding was confirmed, so the
// distance driven before that report is charged too. A pickup the car could not have left from in
// the time since boarding starts the route at the report instead.
function firstLeg(order, location, now) {
  const p = order.pickup
  if (!p || !(order.boardedAt <= now)) return appendLeg([], location, now)
  const start = /** @type {[number, number, number]} */ ([p.longitude, p.latitude, order.boardedAt])
  const leg = appendLeg([start], location, now)
  if (leg) return leg
  // Still at the pickup: start there, so a long stop counts from boarding.
  if (plausible(start, location, now)) return { route: [start], meters: 0 }
  return appendLeg([], location, now)
}
// At drop-off: the leg from the last recorded point to where the driver confirmed it. Returns the
// route and distance to save, or null when there is no plausible new leg.
function lastLeg(order, location, now) {
  if (!location || order.status !== 'riding') return null
  const route = routeOf(order)
  const leg = route.length ? appendLeg(route, location, now, 1) : firstLeg(order, location, now)
  return leg && leg.meters > 0 ? { route: leg.route, tripMeters: driven(order) + leg.meters } : null
}
// Called from the driver's location report while a trip is running. The order row is locked.
async function record(repo, order, location, now) {
  if (order.status !== 'riding') return
  const route = routeOf(order)
  const leg = route.length ? appendLeg(route, location, now) : firstLeg(order, location, now)
  const patch = {}
  if (leg) {
    patch.route = leg.route
    patch.tripMeters = driven(order) + leg.meters
  } else if (
    stoppedSince(route, now) >= risk.longStopMinutes * 60000 &&
    (!order.stopAlertAt || order.stopAlertAt < route[route.length - 1][2])
  ) {
    patch.stopAlertAt = now
    await alertStaff(repo, order, 'longStop', '行程中停留超过 ' + risk.longStopMinutes + ' 分钟', now)
  }
  if (Object.keys(patch).length) await repo.update('orders', order.id, patch)
}
const km = (m) => (m / 1000).toFixed(1) + ' 公里'
const longer = (meters, expected) =>
  expected > 0 && meters > expected * risk.detourFactor && meters - expected >= risk.detourMinMeters
// At drop-off: freeze the fare and flag a route much longer than expected: longer than the
// booking estimate, or, with or without one, longer than the road distance the straight line from
// the pickup to where the trip ended suggests.
async function settle(repo, order, rule, adjustments, now) {
  const trip = measure({ ...order, completedAt: now }, now)
  const fare = computeFare(ruleOf(order, rule), trip, adjustments)
  const route = routeOf(order)
  const end = route[route.length - 1]
  const direct =
    end && order.pickup
      ? Math.round(trackMeters([[order.pickup.longitude, order.pickup.latitude, 0], end]) * roadFactor)
      : 0
  const reasons = []
  if (longer(trip.meters, order.estimateMeters)) reasons.push('预估 ' + km(order.estimateMeters))
  if (longer(trip.meters, direct)) reasons.push('起终点直线折算 ' + km(direct))
  if (reasons.length)
    await alertStaff(repo, order, 'detour', '实际里程 ' + km(trip.meters) + '，' + reasons.join('，'), now)
  if (adjustments.length)
    await alertStaff(
      repo,
      order,
      'fareChange',
      adjustments.map((a) => a.reason + ' ' + (a.amount / 100).toFixed(2) + ' 元').join('；'),
      now,
    )
  return fare
}
// A phone that was off or an app that was killed ends the shift without going off duty. The clock
// for 连续接单 then starts again, unless a trip is still running.
function shiftEnded(driver, live, now) {
  return !driver.activeOrderId && !(live?.lastSeenAt > now - risk.shiftGapMinutes * 60000)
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
    areaId: driver.areaId,
    detail: '连续接单超过 ' + Math.round(risk.fatigueMinutes / 60) + ' 小时',
    createdAt: now,
  })
  return true
}
// Timer: a running trip whose driver stopped reporting (phone off, app killed) raises one alert per
// silence, so staff can reach both parties and close the trip early.
async function watchTrips(db, transact) {
  if (!db.silentTrips) return { silentTrips: 0 }
  const ids = await db.silentTrips(Date.now() - risk.silentMinutes * 60000, 50)
  let raised = 0
  for (const id of ids) {
    const inserted = await transact(db, async (repo, now) => {
      const order = await repo.read('orders', id)
      if (order?.status !== 'riding') return false
      const presence = await repo.read('driverPresence', order.driverId)
      const last = Math.max(order.boardedAt || 0, presence?.lastSeenAt || 0)
      if (last >= now - risk.silentMinutes * 60000 || (order.silentAlertAt || 0) >= last) return false
      await repo.update('orders', id, { silentAlertAt: now })
      await raise(repo, {
        kind: 'silent',
        orderId: id,
        driverId: order.driverId,
        areaId: order.areaId,
        passengerOpenid: order.passengerOpenid,
        detail: '行程中超过 ' + risk.silentMinutes + ' 分钟未收到司机定位，请联系司机和乘客',
        createdAt: now,
      })
      return true
    })
    if (inserted) raised++
  }
  return { silentTrips: raised }
}
module.exports = { measure, liveFare, record, settle, fatigue, shiftEnded, ruleOf, watchTrips, lastLeg }
