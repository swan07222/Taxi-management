// @ts-check
// The order lifecycle: who is asking, the read view and the state transitions.
// All repository calls in one invocation use the same transaction.
// No data from the simulator, client identity, price or clock is trusted.
const {
  change,
  active,
  validPlace,
  distance,
  redispatchReasons,
  passengerLateReason,
  serves,
} = require('../shared/dispatch')
const { leaseMs, tripReviewAfter, driftMeters } = require('../shared/contracts')
const { adjustmentInput, driverExtras, maxExtraTotal } = require('../shared/fare')
const { maxSpeed, jumpSlackMeters } = require('../shared/areas')
const { place, noMaskedNumber } = require('../shared/records.cjs')
const { check } = require('../core/errors')
const { decode, driverView, result, recent, finish, bookingSettings } = require('../core/model')
const { rulesFor, options } = require('../core/config')
const { requireTerms } = require('../core/terms')
const { bumpDriver, bumpPassenger } = require('../core/scores')
const { driverFor, requirePapers } = require('../account/drivers')
const { settle, ruleOf, lastLeg } = require('./trips')
const { view } = require('./detail')
const { create } = require('./create')
const { CANCEL_WINDOW, MAX_REDISPATCHES, redispatch, faultOf, driverCancelled } = require('./cancellation')
const { isBlocked } = require('../safety/blocks')

async function handle(repo, uid, input, clock = Date.now) {
  const user = await repo.read('users', uid)
  check(user && user.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  check(user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
  const { action, id } = input
  if (action === 'create') return create(repo, uid, user, input, clock())
  check(
    ['get', 'accept', 'arrive', 'board', 'complete', 'cancel'].includes(action) &&
      typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 100,
    '参数不正确',
    'INVALID',
  )
  const o = decode(await repo.read('orders', id))
  // A driver retrying a cancel that already handed the call back no longer holds the order.
  if (action === 'cancel' && o.passenger !== uid && user.driverId && o.driverId !== user.driverId) {
    const handedBack = await repo.read('declines', o.id + ':' + user.driverId)
    if (handedBack?.redispatch && handedBack.reason === input.reason) return result(o)
  }
  const party = await partyOf(repo, uid, user, o, action)
  if (action === 'get') return view(repo, o, party, clock(), input.routeAfter)
  return transition(repo, uid, user, o, party, input, clock)
}
// Who is asking: the passenger who booked, or a driver (any driver may try to accept a call;
// otherwise only the order's driver).
async function partyOf(repo, uid, user, o, action) {
  const owner = o.passenger === uid
  let driver = null
  let presence = null
  let papers = null
  if (!owner) {
    const record = await driverFor(repo, uid, user)
    if (action === 'accept' || action === 'arrive') presence = await repo.read('driverPresence', record._id)
    driver = driverView(record, presence)
    check(action === 'accept' || o.driverId === driver.id)
    if (action === 'accept') {
      check(!user.activeOrderId && driver.place, '请先更新定位或结束当前订单', 'ACTIVE_ORDER')
      papers = record
    }
  }
  return { owner, driver, presence, papers }
}

// The position 已到达 is checked against: the location sent with the request when it agrees with the
// last report, otherwise the last report while it is fresh. Without a fresh report the sent location
// counts only if the car could have driven there since the last report.
function arrivalPlace(presence, location, now) {
  const last = presence?.location ? place(presence.location, '司机位置') : null
  const fresh = last && presence.lastSeenAt >= now - leaseMs ? last : null
  if (location && validPlace(location)) {
    if (fresh) return distance(fresh, location) < 1000 ? location : fresh
    const reach = (Math.max(0, now - (presence?.lastSeenAt || now)) / 1000) * maxSpeed + jumpSlackMeters
    if (last && distance(last, location) <= reach + 1000) return location
  }
  return fresh
}
const changedFields = [
  'status',
  'driverId',
  'acceptedAt',
  'arrivedAt',
  'boardedAt',
  'completedAt',
  'cancelledAt',
  'expiredAt',
  'cancelBy',
  'reason',
]
// Only a new acceptance needs to read booking settings and check assignment ownership.
async function acceptanceRadius(repo, user, o, driver, papers, location, clock, seenAt = 0) {
  requireTerms(user)
  const start = clock()
  if (location && driver) {
    check(
      validPlace(location) && distance(driver.place, location) < driftMeters(seenAt || start, start),
      '请更新司机定位',
      'OUT_OF_RANGE',
    )
    driver.place = location
  }
  const settings = o.expiresAt > start ? await bookingSettings(repo) : null
  if (settings && driver) {
    const { dispatch } = await rulesFor(repo, settings, o)
    if (dispatch.mode === 'assign')
      check(o.assignedTo === driver.id && o.assignedUntil > clock(), '这单已派给其他司机', 'NOT_ASSIGNED')
    else
      check(
        !o.assignedTo || o.assignedTo === driver.id || !(o.assignedUntil > clock()),
        '这单已派给其他司机',
        'NOT_ASSIGNED',
      )
    check(serves(papers?.areaId, o), '不在您的服务区域', 'OUT_OF_RANGE')
  }
  // A passenger's 黑名单 keeps that driver from taking their calls, even one opened a moment ago.
  if (driver) check(!(await isBlocked(repo, o.passenger, driver.id)), '当前无法接这一单', 'NOT_ASSIGNED')
  // A driver who handed the call back (breakdown, blocked road, or staff 改派) cannot take it again.
  if (driver && o.redispatches > 0) {
    const handed = await repo.read('declines', o.id + ':' + driver.id)
    check(!handed?.redispatch, '这单已转给其他司机', 'NOT_ASSIGNED')
  }
  return settings ? settings.radiusMeters : 0
}
// accept, arrive, board, complete and cancel.
async function transition(repo, uid, user, o, { owner, driver, presence, papers }, input, clock) {
  const { action, id } = input
  check(!owner || action === 'cancel')
  const accepting = action === 'accept' && o.status === 'pending'
  const radiusMeters = accepting
    ? await acceptanceRadius(repo, user, o, driver, papers, input.location, clock, presence?.lastSeenAt)
    : 0
  const cancelReasons = action === 'cancel' && !owner ? (await options(repo)).cancelReasons : undefined
  // Acquiring order, driver and presence locks can outlast either deadline.
  const now = clock()
  if (action === 'arrive' && driver && o.status === 'accepted')
    driver.place = arrivalPlace(presence, input.location, now)
  if (action === 'complete' && o.status === 'riding') {
    check(o.boardedAt > now - tripReviewAfter, '行程已超时，请联系客服结束行程', 'STATE_CHANGED')
    // Only a position the car could have reached since the last report extends the route.
    if (driver && validPlace(input.location)) driver.dropOff = input.location
  }
  if (
    action === 'cancel' &&
    !owner &&
    driver?.activeId === o.id &&
    (o.status === 'accepted' || o.status === 'arrived') &&
    redispatchReasons.includes(input.reason) &&
    cancelReasons?.includes(input.reason) &&
    (o.redispatches || 0) < MAX_REDISPATCHES
  )
    return redispatch(repo, o, driver.id, input.reason, now)
  if (accepting && papers) requirePapers(papers, now)
  if (driver && action === 'accept') driver.online = driver.online && presence?.lastSeenAt >= now - leaseMs
  const next = change(o, action, uid, driver, now, radiusMeters, input.reason, cancelReasons)
  if (next === o) return result(next)
  const changes = await transitionPatch(repo, o, next, owner, driver, input.extras, now)
  await repo.update('orders', id, changes)
  if (o.status === 'pending' && next.status !== 'pending') await repo.remove('offers', id)
  if (!active(next)) await finish(repo, next)
  else if (action === 'accept' && driver) {
    await repo.update('drivers', driver.id, { activeOrderId: id })
    await repo.update('driverPresence', driver.id, { activeOrderId: id })
  }
  if (owner && next.status === 'cancelled')
    await repo.update('users', uid, { cancels: [...recent(user.cancels, now - CANCEL_WINDOW), now] })
  await count(repo, o, next, changes, now)
  if (changes.notifyPending) return { ...result(next), notify: true }
  return result(next)
}
async function transitionPatch(repo, o, next, owner, driver, extras, now) {
  const changes = {}
  for (const field of changedFields) if (next[field] !== o[field]) changes[field] = next[field]
  if (next.status === 'accepted' && o.status === 'pending') {
    changes.assignedTo = ''
    changes.assignedUntil = null
    if (driver?.place) changes.acceptMeters = Math.round(distance(driver.place, o.pickup))
  }
  if (owner && next.status === 'cancelled' && next.reason === passengerLateReason && !o.arrivedAt) {
    next.driverStalled = await stalled(repo, o, now)
    changes.driverStalled = next.driverStalled
  }
  if (next.status === 'completed') {
    // The driver's position at drop-off closes the metered route. Without it, the last report does.
    const leg = lastLeg(o, driver?.dropOff, now)
    if (leg) Object.assign(changes, leg)
    Object.assign(changes, await settlement(repo, o, leg ? { ...next, ...leg } : next, extras, now))
  }
  if (next.status === 'cancelled') changes.fault = await faultOf(repo, next)
  // A masked number ends with the trip. PostgreSQL triggers queue its revocation and keep the
  // recording link. A passenger who calls about a lost item gets a new number.
  if (!active(next) && (o.privacyNumber || o.privacyBinding)) Object.assign(changes, noMaskedNumber)
  // Commit the delivery request with the reservation, before any external calls.
  const event = noticeOf(o, next, owner)
  if (event)
    Object.assign(changes, { notifyPending: true, notifyEvent: event, notifyAt: now, notifyAttempts: 0 })
  else if (o.notifyPending) changes.notifyPending = false
  return changes
}
// Which subscription message, if any, this change sends the passenger.
function noticeOf(o, next, owner) {
  if (!process.env[templateEnv[next.status] || ''] || next.status === o.status) return ''
  const wants = (e) => (Array.isArray(o.subscriptions) ? o.subscriptions.includes(e) : false)
  if (next.status === 'accepted') return o.subscribed || wants('accepted') ? 'accepted' : ''
  if (next.status === 'arrived') return wants('arrived') ? 'arrived' : ''
  if (next.status === 'cancelled' && !owner) return wants('closed') ? 'closed' : ''
  return ''
}
const templateEnv = {
  accepted: 'ACCEPT_TEMPLATE_ID',
  arrived: 'ARRIVE_TEMPLATE_ID',
  cancelled: 'CLOSED_TEMPLATE_ID',
}
// 司机迟迟未到: the driver is no closer to the pickup than when they accepted, or stopped reporting.
async function stalled(repo, o, now) {
  if (!o.driverId || !Number.isFinite(o.acceptMeters)) return false
  const live = await repo.read('driverPresence', o.driverId)
  if (!live?.location || live.lastSeenAt < now - leaseMs) return true
  return distance(place(live.location, ''), o.pickup) >= o.acceptMeters - 100
}
// At drop-off: the driver's extras within the per-trip cap, then the fare frozen under the rule
// saved with the booking (today's rule for older orders).
async function settlement(repo, o, next, extras, now) {
  const { extraReasons } = await options(repo)
  const added = (Array.isArray(extras) ? extras : []).map((e) =>
    adjustmentInput(e, 'driver', now, extraReasons),
  )
  check(added.every(Boolean), '附加费填写不正确', 'INVALID')
  const adjustments = [...(Array.isArray(o.adjustments) ? o.adjustments : []), ...added]
  check(
    driverExtras(adjustments) <= maxExtraTotal,
    '附加费合计不能超过 ' + maxExtraTotal / 100 + ' 元',
    'INVALID',
  )
  const rule = ruleOf(o, null) || (await rulesFor(repo, await repo.read('settings', 'default'), o)).fare
  return { adjustments, fare: await settle(repo, next, rule, adjustments, now) }
}
// Driver and passenger counters that feed the service score and the staff views.
async function count(repo, before, next, changes, now) {
  if (next.status === 'accepted' && before.status === 'pending')
    await bumpDriver(repo, next.driverId, (s) => s.accepted++, now)
  if (next.status === 'completed' && before.status !== 'completed') {
    await bumpDriver(repo, next.driverId, (s) => s.completed++, now, { lastTripAt: now })
    await bumpPassenger(repo, next.passenger, (s) => s.completed++)
  }
  if (next.status !== 'cancelled' || before.status === 'cancelled') return
  await bumpPassenger(repo, next.passenger, (s) => s.cancelled++)
  if (next.cancelBy !== 'driver' || !next.driverId) return
  await driverCancelled(repo, next, changes.fault, now, next.reason)
}
module.exports = { handle }
