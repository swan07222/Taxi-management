// @ts-check
// The metered part of a booking: boarding to drop-off. The driver's location reports build the
// route; the fare comes from the distance driven, the time and the waiting time at the pickup.
const { computeFare, fareRuleInput, roadFactor } = require('./fare')
const { extend, trackMeters, legMeters, risk, stoppedSince, maxSpeed } = require('./areas')
const { raise } = require('./scores')

const routeOf = (order) => (Array.isArray(order.route) ? order.route : [])
// The running distance kept on the order. Orders metered before it existed use the route.
function driven(order) {
  return Number.isFinite(order.tripMeters) ? order.tripMeters : trackMeters(routeOf(order))
}
// The fare rule the booking was made under; orders from before the snapshot use today's rule.
function ruleOf(order, current) {
  return fareRuleInput(order.fareRule) || current
}
function measure(order, now) {
  const end = order.completedAt || now
  const startedAt = order.boardedAt || end
  const seconds = Math.max(0, (end - startedAt) / 1000)
  return {
    // No car covers more than the riding time at the top plausible speed.
    meters: Math.round(Math.min(driven(order), seconds * maxSpeed)),
    seconds,
    waitSeconds:
      order.arrivedAt && order.boardedAt ? Math.max(0, (order.boardedAt - order.arrivedAt) / 1000) : 0,
    startedAt,
  }
}
function liveFare(order, rule, now) {
  if (order.fare && order.status === 'completed') return order.fare
  return computeFare(
    ruleOf(order, rule),
    measure(order, now),
    Array.isArray(order.adjustments) ? order.adjustments : [],
  )
}
// Called from the driver's location report while a trip is running. The order row is locked.
async function record(repo, order, location, now) {
  if (order.status !== 'riding') return
  const route = routeOf(order)
  const next = extend(route, location, now)
  const patch = {}
  if (next !== route) {
    patch.route = next
    // Count the new leg before any thinning can shorten the stored route. A gap while the app was
    // hidden counts as the straight line between the two reports.
    const last = route[route.length - 1]
    patch.tripMeters = driven(order) + (last ? legMeters(last, next[next.length - 1]) : 0)
  } else if (
    stoppedSince(route, now) >= risk.longStopMinutes * 60000 &&
    (!order.stopAlertAt || order.stopAlertAt < route[route.length - 1][2])
  ) {
    patch.stopAlertAt = now
    await raise(repo, {
      kind: 'longStop',
      orderId: order.id,
      driverId: order.driverId,
      areaId: order.areaId,
      passengerOpenid: order.passenger,
      detail: '行程中停留超过 ' + risk.longStopMinutes + ' 分钟',
      createdAt: now,
    })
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
    await raise(repo, {
      kind: 'detour',
      orderId: order.id,
      driverId: order.driverId,
      areaId: order.areaId,
      passengerOpenid: order.passenger,
      detail: '实际里程 ' + km(trip.meters) + '，' + reasons.join('，'),
      createdAt: now,
    })
  if (adjustments.length)
    await raise(repo, {
      kind: 'fareChange',
      orderId: order.id,
      driverId: order.driverId,
      areaId: order.areaId,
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
  for (const id of ids)
    await transact(db, async (repo, now) => {
      const order = await repo.read('orders', id)
      if (order?.status !== 'riding') return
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
    })
  return { silentTrips: ids.length }
}
module.exports = { measure, liveFare, record, settle, fatigue, ruleOf, watchTrips }
