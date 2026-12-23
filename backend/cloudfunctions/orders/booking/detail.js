// @ts-check
// The caller authorizes the party and owns the transaction, including any write retry.
const { leaseMs } = require('../shared/contracts')
const { active } = require('../shared/dispatch')
const { check } = require('../core/errors')
const { estimate, roadFactor } = require('../shared/fare')
const { averageRating, stats, currentScore, freeCancelWindow, contactWindow } = require('../shared/quality')
const { rulesFor } = require('../core/config')
const { liveFare, ruleOf } = require('./trips')
const { passOn, retryUnassigned, retryDue } = require('./assign')
const { place } = require('../shared/records.cjs')
const { result, expire } = require('../core/model')
const privacy = require('../safety/privacy')
const { isBlocked } = require('../safety/blocks')

// The read view. Returns null when a read-only pass finds work that needs a write pass.
// `routeAfter` asks for the recorded points after that time; without it the route is left out, so
// the polls of a long trip do not resend up to 2,000 points every few seconds.
async function view(repo, o, { owner, driver }, now, routeAfter) {
  // A due call needs a fresh, locked check before we release either reservation.
  if (repo.readOnly && o.status === 'pending' && o.expiresAt <= now) return null
  if (!(await advance(repo, o, owner, now))) return null
  const current = await expire(repo, o, now)
  /** @type {import('../../../../shared/contracts/orders').Detail & { alertDue?: boolean }} */
  const detail = {
    ...result(current),
    pickup: current.pickup,
    destination: current.destination,
    reason: current.reason || '',
    cancelBy: current.cancelBy || '',
    acceptedAt: current.acceptedAt,
    arrivedAt: current.arrivedAt,
    boardedAt: current.boardedAt,
    completedAt: current.completedAt,
  }
  const inCar = owner || (driver && current.driverId === driver.id)
  await fareView(repo, current, detail, !!inCar, now, routeAfter)
  if (owner && current.status === 'completed') {
    detail.rated = current.rated === true
    if (repo.find)
      detail.complained = !!(
        await repo.find(
          'tickets',
          { kind: 'complaint', orderId: current.id, fromOpenid: current.passenger },
          { fields: ['_id'], limit: 1 },
        )
      ).length
    if (current.driverId && current.completedAt + contactWindow > now)
      detail.contactUntil = current.completedAt + contactWindow
    // The trip names the driver, so it is where the passenger can put them on their 黑名单.
    if (current.driverId) {
      detail.blockable = true
      detail.blocked = await isBlocked(repo, current.passenger, current.driverId)
    }
  }
  if (owner && (current.status === 'accepted' || current.status === 'arrived') && !current.arrivedAt)
    detail.freeCancelUntil = current.acceptedAt + freeCancelWindow
  if (owner && current.status === 'pending' && current.redispatchedAt) detail.redispatched = true
  // Removed before the reply: staff offered this call to drivers who have not been messaged yet.
  if (current.status === 'pending' && current.alertsChecked === false) detail.alertDue = true
  if (current.driverId && active(current)) await partiesView(repo, current, detail, owner, driver, now)
  return detail
}
// An assignment that ran out, or a call nobody holds in assignment mode, moves on in a write pass.
// False when that is due but this pass is read-only.
async function advance(repo, o, owner, now) {
  if (o.status !== 'pending' || o.expiresAt <= now) return true
  if (o.assignedTo && o.assignedUntil <= now) {
    if (repo.readOnly) return false
    await passOn(repo, o, now)
  } else if (!o.assignedTo && owner && retryDue(o, now)) {
    const settings = await repo.read('settings', 'default')
    const { dispatch } = await rulesFor(repo, settings, o)
    if (dispatch.mode === 'assign') {
      if (repo.readOnly) return false
      await retryUnassigned(repo, o, now)
    }
  }
  return true
}
// The booking estimate, and for the people in the car the running or final fare.
async function fareView(repo, current, detail, inCar, now, routeAfter) {
  // Orders booked before fare rules were saved with them are priced by today's rules.
  const saved = ruleOf(current, null)
  const settings =
    !saved && (current.destination || current.boardedAt) ? await repo.read('settings', 'default') : null
  const rule = saved || (settings ? (await rulesFor(repo, settings, current)).fare : null)
  if (rule && current.estimateMeters > 0)
    detail.estimate = {
      meters: current.estimateMeters,
      fare: estimate(rule, current.estimateMeters / roadFactor, current.createdAt).total,
    }
  if (rule && inCar && current.boardedAt) {
    const fare = liveFare(current, rule, now)
    detail.trip = { meters: fare.meters, seconds: fare.seconds, waitSeconds: fare.waitSeconds, fare }
    if (Number.isSafeInteger(routeAfter))
      detail.trip.route = (Array.isArray(current.route) ? current.route : []).filter((p) => p[2] > routeAfter)
  }
}
// The other party of an open order. With masked numbers configured a real number is never shown;
// until a masked number is bound the phone is empty and calls go through `contact`.
async function partiesView(repo, current, detail, owner, driver, now) {
  const reachable = (real) => privacy.current(current, now) || (privacy.configured() ? '' : real)
  if (owner) {
    const d = await repo.read('drivers', current.driverId)
    check(d?.activeOrderId === current.id, '司机订单状态已变更', 'STATE_CHANGED')
    const live = await repo.read('driverPresence', current.driverId)
    const s = stats(d.stats)
    detail.driver = {
      name: d.name,
      phone: reachable(d.phone),
      plate: d.plate,
      model: d.vehicleModel,
      score: currentScore(d, now),
      rating: s.ratingCount ? Math.round(averageRating(s) * 10) / 10 : 0,
      location: live?.location && live.lastSeenAt >= now - leaseMs ? place(live.location, '司机位置') : null,
    }
  } else {
    check(driver?.activeId === current.id, '司机订单状态已变更', 'STATE_CHANGED')
    detail.phone = reachable(current.passengerPhone)
    const passenger = await repo.read('users', current.passenger)
    detail.nickname = passenger?.nickname || ''
    detail.note = current.note || ''
  }
}
module.exports = { view }
