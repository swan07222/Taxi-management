// @ts-check
// A new booking: retries, abuse limits, area rules and the first assignment.
const { active, newOrder, distance, cell } = require('../shared/dispatch')
const { passengerDefaults } = require('../shared/quality')
const { roadFactor } = require('../shared/fare')
const { check } = require('../core/errors')
const { decode, result, recent, expire, bookingSettings } = require('../core/model')
const { rulesAt } = require('../core/config')
const { requireTerms } = require('../core/terms')
const { assignNext } = require('./assign')
const { CANCEL_WINDOW } = require('./cancellation')

// Abuse limits: one person must not be able to spam every nearby driver.
const CALLS_PER_HOUR = 6
const CANCELS_PER_WINDOW = 3
const events = ['accepted', 'arrived', 'closed']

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
  // The subscription messages the passenger accepted. `subscribed` alone means acceptance only.
  const subscriptions = Array.isArray(input.subscriptions)
    ? events.filter((e) => input.subscriptions.includes(e))
    : []
  const row = {
    passengerOpenid: uid,
    passengerPhone: user.phone,
    subscribed: input.subscribed === true || subscriptions.includes('accepted'),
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
  if (subscriptions.length) row.subscriptions = subscriptions
  if (rules.area) row.areaId = rules.area._id
  if (rules.zone) row.zoneId = rules.zone._id
  // The fare rule in force at booking prices the estimate, the meter and the final fare.
  row.fareRule = rules.fare
  order.id = await repo.insert('orders', row)
  await repo.set('offers', order.id, { cell: cell(pickup), createdAt: now, expiresAt: order.expiresAt })
  const counters = { ...passengerDefaults, ...(user.stats || {}) }
  await repo.update('users', uid, {
    activeOrderId: order.id,
    requests: [...requests, { key: requestId, id: order.id, at: now }],
    calls: [...calls, now],
    stats: { ...counters, orders: counters.orders + 1 },
  })
  if (rules.dispatch.mode === 'assign')
    await assignNext(
      repo,
      { ...order, passenger: uid, areaId: row.areaId || '', zoneId: row.zoneId || '', assignTried: [] },
      settings,
      rules.dispatch,
      now,
    )
  return result(order)
}
module.exports = { create }
