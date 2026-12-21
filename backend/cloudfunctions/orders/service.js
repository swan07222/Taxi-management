// @ts-check
// Booking and the order lifecycle: create, the read view and the state transitions.
// All repository calls in one invocation use the same transaction.
// No data from the simulator, client identity, price or clock is trusted.
const { leaseMs } = require('./contracts')
const { change, active, newOrder, validPlace, distance, cell } = require('./dispatch')
const { driverFor, requirePapers } = require('./drivers')
const { requireTerms } = require('./terms')
const { check } = require('./errors')
const { estimate, roadFactor, adjustmentInput, driverExtras, maxExtraTotal } = require('./fare')
const { cancelFault, averageRating, stats } = require('./quality')
const { risk } = require('./areas')
const { dayStart } = require('./contracts')
const { rulesAt, rulesFor, options } = require('./config')
const { liveFare, settle, ruleOf } = require('./trips')
const { bumpDriver, bumpPassenger, raise } = require('./scores')
const { assignNext, passOn, retryUnassigned, retryDue } = require('./assign')
const { place, decode, driverView, result, recent, finish, expire, bookingSettings } = require('./model')
const privacy = require('./privacy')

// Abuse limits: one person must not be able to spam every nearby driver.
const CALLS_PER_HOUR = 6
const CANCEL_WINDOW = 30 * 60000
const CANCELS_PER_WINDOW = 3

async function create(repo, uid, user, input, now) {
  const { requestId, pickup, destination = null } = input
  check(typeof requestId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(requestId), '请求编号无效', 'INVALID')
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 60) : ''
  // Preserve retry keys across intervening bookings, bounded by the hourly call limit.
  const requests = (user.requests || []).filter((entry) => entry.at > now - 3600000)
  const priorId =
    requests.find((entry) => entry.key === requestId)?.id ||
    (user.lastRequestId === requestId && user.lastOrderId)
  if (priorId) {
    const previous = await repo.read('orders', priorId)
    check(previous?.passengerOpenid === uid, '订单状态已变更', 'STATE_CHANGED')
    return result(await expire(repo, decode(previous), now))
  }
  requireTerms(user)
  if (user.activeOrderId) {
    const current = decode(await repo.read('orders', user.activeOrderId))
    check(!active(await expire(repo, current, now)), '已有进行中的叫车', 'ACTIVE_ORDER')
  }
  if (user.driverId) {
    const driver = await repo.read('drivers', user.driverId)
    check(driver && !driver.activeOrderId && !driver.online, '请先停止接单', 'ACTIVE_ORDER')
  }
  const calls = recent(user.calls, now - 3600000)
  check(calls.length < CALLS_PER_HOUR, '叫车过于频繁，请稍后再试', 'RATE_LIMITED')
  const cancels = recent(user.cancels, now - CANCEL_WINDOW)
  check(cancels.length < CANCELS_PER_WINDOW, '取消次数过多，请 30 分钟后再叫车', 'RATE_LIMITED')
  const settings = await bookingSettings(repo)
  const { orderTimeoutSeconds: timeout } = settings
  check(Number.isInteger(timeout) && timeout > 0, '请检查叫车设置', 'NOT_CONFIGURED')
  const order = newOrder('', uid, pickup, destination, now, timeout)
  const rules = await rulesAt(repo, settings, pickup)
  check(rules.allowed, rules.reason, 'OUT_OF_SERVICE')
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
    row.estimateMeters = Math.round(distance(pickup, destination) * roadFactor)
  }
  if (note) row.note = note
  if (rules.area) row.areaId = rules.area._id
  // The fare rule in force at booking prices the estimate, the meter and the final fare.
  row.fareRule = rules.fare
  order.id = await repo.insert('orders', row)
  await repo.set('offers', order.id, { cell: cell(pickup), createdAt: now, expiresAt: order.expiresAt })
  const counters = { orders: 0, completed: 0, cancelled: 0, complaints: 0, ...(user.stats || {}) }
  await repo.update('users', uid, {
    activeOrderId: order.id,
    requests: [...requests, { key: requestId, id: order.id, at: now }],
    calls: [...calls, now],
    stats: { ...counters, orders: counters.orders + 1 },
  })
  if (rules.dispatch.mode === 'assign')
    await assignNext(
      repo,
      { ...order, passenger: uid, areaId: row.areaId || '', assignTried: [] },
      settings,
      rules.dispatch,
      now,
    )
  return result(order)
}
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
  const party = await partyOf(repo, uid, user, o, action)
  if (action === 'get') return view(repo, o, party, clock())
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
    if (action === 'accept') presence = await repo.read('driverPresence', record._id)
    driver = driverView(record, presence)
    check(action === 'accept' || o.driverId === driver.id)
    if (action === 'accept') {
      check(!user.activeOrderId && driver.place, '请先更新定位或结束当前订单', 'ACTIVE_ORDER')
      papers = record
    }
  }
  return { owner, driver, presence, papers }
}

// The read view. Returns null when a read-only pass finds work that needs a write pass.
async function view(repo, o, { owner, driver }, now) {
  // A due call needs a fresh, locked check before we release either reservation.
  if (repo.readOnly && o.status === 'pending' && o.expiresAt <= now) return null
  if (!(await advance(repo, o, owner, now))) return null
  const current = await expire(repo, o, now)
  /** @type {import('../../../shared/contracts/orders').Detail} */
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
  await fareView(repo, current, detail, !!inCar, now)
  if (owner && current.status === 'completed') detail.rated = current.rated === true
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
    const { dispatch } = await rulesFor(repo, settings, o.areaId)
    if (dispatch.mode === 'assign') {
      if (repo.readOnly) return false
      await retryUnassigned(repo, o, now)
    }
  }
  return true
}
// The booking estimate, and for the people in the car the running or final fare.
async function fareView(repo, current, detail, inCar, now) {
  // Orders booked before fare rules were saved with them are priced by today's rules.
  const saved = ruleOf(current, null)
  const settings =
    !saved && (current.destination || current.boardedAt) ? await repo.read('settings', 'default') : null
  const rule = saved || (settings ? (await rulesFor(repo, settings, current.areaId)).fare : null)
  if (rule && current.estimateMeters > 0)
    detail.estimate = {
      meters: current.estimateMeters,
      fare: estimate(rule, current.estimateMeters / roadFactor, current.createdAt).total,
    }
  if (rule && inCar && current.boardedAt) {
    const fare = liveFare(current, rule, now)
    detail.trip = {
      meters: fare.meters,
      seconds: fare.seconds,
      waitSeconds: fare.waitSeconds,
      fare,
      route: Array.isArray(current.route) ? current.route : [],
    }
  }
}
// The other party of an open order. With masked numbers configured a real number is never shown;
// until a masked number is bound the phone is empty and calls go through `contact`.
async function partiesView(repo, current, detail, owner, driver, now) {
  const reachable = (real) => current.privacyNumber || (privacy.configured() ? '' : real)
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
      score: Number.isFinite(d.score) ? d.score : 100,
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
// accept, arrive, board, complete and cancel.
async function transition(repo, uid, user, o, { owner, driver, presence, papers }, input, clock) {
  const { action, id } = input
  check(!owner || action === 'cancel')
  const accepting = action === 'accept' && o.status === 'pending'
  if (accepting) requireTerms(user)
  if (accepting && input.location && driver) {
    check(
      validPlace(input.location) && distance(driver.place, input.location) < 250,
      '请更新司机定位',
      'OUT_OF_RANGE',
    )
    driver.place = input.location
  }
  // Losing and replayed acceptance attempts don't need to read the global settings.
  const settings = accepting && o.expiresAt > clock() ? await bookingSettings(repo) : null
  const radiusMeters = settings ? settings.radiusMeters : 0
  if (settings && driver) {
    const { dispatch } = await rulesFor(repo, settings, o.areaId)
    if (dispatch.mode === 'assign')
      check(o.assignedTo === driver.id && o.assignedUntil > clock(), '这单已派给其他司机', 'NOT_ASSIGNED')
    else check(!o.assignedTo || o.assignedTo === driver.id, '这单已派给其他司机', 'NOT_ASSIGNED')
    check(!papers?.areaId || !o.areaId || papers.areaId === o.areaId, '不在您的服务区域', 'OUT_OF_RANGE')
  }
  const cancelReasons = action === 'cancel' && !owner ? (await options(repo)).cancelReasons : undefined
  // Acquiring order, driver and presence locks can outlast either deadline.
  const now = clock()
  if (accepting && papers) requirePapers(papers, now)
  if (driver && action === 'accept') driver.online = driver.online && presence?.lastSeenAt >= now - leaseMs
  const next = change(o, action, uid, driver, now, radiusMeters, input.reason, cancelReasons)
  if (next === o) return result(next)
  const changes = {}
  for (const field of changedFields) if (next[field] !== o[field]) changes[field] = next[field]
  if (next.status === 'accepted' && o.status === 'pending') {
    changes.assignedTo = ''
    changes.assignedUntil = null
  }
  if (next.status === 'completed') Object.assign(changes, await settlement(repo, o, next, input.extras, now))
  if (next.status === 'cancelled') changes.fault = await faultOf(repo, next)
  // Commit the delivery request with the reservation, before any external calls.
  const notify =
    action === 'accept' && next.status === 'accepted' && o.subscribed && !!process.env.ACCEPT_TEMPLATE_ID
  if (notify) Object.assign(changes, { notifyPending: true, notifyAt: now, notifyAttempts: 0 })
  if (o.notifyPending && next.status !== 'accepted') changes.notifyPending = false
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
  if (notify) return { ...result(next), notify: true }
  return result(next)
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
  const rule =
    ruleOf(o, null) || (await rulesFor(repo, await repo.read('settings', 'default'), o.areaId)).fare
  return { adjustments, fare: await settle(repo, next, rule, adjustments, now) }
}
// 无法联系乘客 needs the free waiting time of the fare rule that priced the trip.
async function faultOf(repo, order) {
  if (order.cancelBy !== 'driver' || order.reason !== '无法联系乘客') return cancelFault(order)
  const rule =
    ruleOf(order, null) || (await rulesFor(repo, await repo.read('settings', 'default'), order.areaId)).fare
  return cancelFault(order, rule?.freeWaitMinutes)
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
  // Only cancellations the driver is responsible for lower the score, but every driver
  // cancellation counts toward the daily frequent-cancel alert.
  let today = 0
  await bumpDriver(
    repo,
    next.driverId,
    (s) => {
      if (changes.fault === 'driver') s.cancels = [...s.cancels, now].slice(-100)
      s.driverCancels = [...s.driverCancels, now].slice(-100)
      today = s.driverCancels.filter((t) => t >= dayStart(now)).length
    },
    now,
  )
  if (today === risk.driverCancelsPerDay)
    await raise(repo, {
      kind: 'frequentCancel',
      orderId: next.id,
      driverId: next.driverId,
      areaId: next.areaId,
      detail: '司机今日已取消 ' + today + ' 单',
      createdAt: now,
    })
}
// place, decode and expire live in model.js; re-exported for existing callers.
module.exports = { handle, place, decode, expire }
