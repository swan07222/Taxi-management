// @ts-check
const { setTimeout: pause } = require('node:timers/promises')
// 指派 mode: the server offers each call to one driver at a time, best ranked first. A driver who
// declines or does not answer in time is skipped and the call passes to the next one.
const { leaseMs } = require('../shared/contracts')
const { isBlocked } = require('../safety/blocks')
const { dispatchRadius, canOffer, serves, distance } = require('../shared/dispatch')
const { rank } = require('../shared/areas')
const { check } = require('../core/errors')
const { dispatchTransaction } = require('../notify/notifications')
const { expiryState } = require('../shared/documents')
const { currentScore } = require('../shared/quality')
const { driverFor } = require('../account/drivers')
const { requireTerms } = require('../core/terms')
const { bumpDriver } = require('../core/scores')
const { decode } = require('../core/model')
const { options, rulesFor } = require('../core/config')

// An unassigned call is looked at again at most this often, however fast the passenger polls.
const retryMs = 10000
// The timer function may run 20 s. Start no new work after these marks, so a pass always finishes.
const passBudgetMs = 8000
const retryBudgetMs = 12000

// Ranked candidates, best first.
async function ranked(repo, order, settings, rules, now, exclude) {
  const radius = dispatchRadius(settings?.radiusMeters)
  // Candidates are free, fresh and not holding another live assignment.
  const rows = repo.candidates
    ? await repo.candidates(
        order.pickup,
        radius,
        now - leaseMs,
        exclude,
        order.passenger,
        now,
        order.areaId || '',
        order.id,
        order.zoneId || '',
      )
    : []
  const list = rows
    .filter((row) => serves(row.areaId, order))
    .map((row) => ({
      id: row._id,
      meters: row.meters,
      score: currentScore(row, now),
      idleMinutes: row.since ? (now - row.since) / 60000 : 60,
    }))
  return rank(list, rules, radius)
}
// Lock the best ranked driver nobody else is using. Waiting for a locked one while holding others
// deadlocks nearby calls, so locked drivers are passed over. When all of them are locked (the only
// driver nearby may just be reporting a location) look again briefly before giving up.
async function claimDriver(repo, ids) {
  if (!repo.claimFirst) return repo.read('drivers', ids[0])
  for (let attempt = 1; ; attempt++) {
    const driver = await repo.claimFirst('drivers', ids)
    if (driver || attempt > 3) return driver
    await pause(20 * attempt)
  }
}
// The best candidate still free once their driver row is locked. Two calls booked at the same
// moment can both rank the same driver first: the second sees the first one's offer here.
async function best(repo, order, settings, rules, now, exclude) {
  const list = await ranked(repo, order, settings, rules, now, exclude)
  if (!repo.find) return list[0]
  let left = list
  for (let checked = 0; checked < 5 && left.length; checked++) {
    const d = await claimDriver(
      repo,
      left.map((row) => row.id),
    )
    if (!d) break
    const candidate = left.find((row) => row.id === d._id)
    left = left.filter((row) => row !== candidate)
    if (!candidate || expiryState(d.expiry, now).expired.length) continue
    const live = await repo.read('driverPresence', candidate.id)
    if (
      !canOffer(d, live, order.passenger, order, order.pickup, settings?.radiusMeters, now - leaseMs) ||
      (await repo.read('declines', order.id + ':' + candidate.id)) ||
      (await isBlocked(repo, order.passenger, candidate.id))
    )
      continue
    const held = await repo.find(
      'orders',
      { status: 'pending', assignedTo: candidate.id, assignedUntil: repo.command.gt(now) },
      { fields: ['_id'], limit: 2 },
    )
    if (held.every((row) => row._id === order.id)) return candidate
  }
  return undefined
}
// Drivers who declined this call with a reason are never offered it again.
async function decliners(repo, orderId) {
  if (!repo.find) return []
  const rows = await repo.find('declines', { orderId }, { fields: ['driverId'], limit: 200 })
  return rows.map((row) => row.driverId).filter(Boolean)
}
/**
 * Choose the next driver for a pending call. Returns the driver id or ''.
 * `skip` is the driver who just let the offer lapse: they cool down until the next pass.
 */
async function assignNext(repo, order, settings, rules, now, skip = '') {
  if (rules.mode !== 'assign' || order.status !== 'pending' || order.expiresAt <= now) {
    // The area may have left 指派 mode while a driver held the call: release it, or every other
    // driver keeps seeing it as taken and the lapsed holder is charged a miss on every pass.
    if (order.status === 'pending' && (order.assignedTo || order.assignedUntil)) {
      await repo.update('orders', order.id, { assignedTo: '', assignedUntil: null })
      order.assignedTo = ''
      order.assignedUntil = null
    }
    return ''
  }
  let tried = Array.isArray(order.assignTried) ? order.assignTried : []
  let chosen = await best(repo, order, settings, rules, now, tried)
  if (!chosen && tried.length) {
    // Everyone untried is busy or away. Start another round with drivers who missed the offer
    // or were busy earlier and are free now, never with drivers who declined it.
    tried = await decliners(repo, order.id)
    chosen = await best(repo, order, settings, rules, now, skip ? [...tried, skip] : tried)
  }
  if (!chosen) {
    // Remember the attempt so passenger polling does not search again before retryMs.
    await repo.update('orders', order.id, {
      ...(order.assignedTo || order.assignedUntil ? { assignedTo: '', assignedUntil: null } : {}),
      assignTried: tried,
      assignCheckedAt: now,
    })
    order.assignedTo = ''
    order.assignedUntil = null
    order.assignTried = tried
    order.assignCheckedAt = now
    return ''
  }
  const assignedUntil = Math.min(order.expiresAt, now + rules.assignSeconds * 1000)
  await repo.update('orders', order.id, {
    assignedTo: chosen.id,
    alertsChecked: false,
    assignedUntil,
    assignTried: [...tried, chosen.id],
    assignCheckedAt: now,
  })
  order.assignedTo = chosen.id
  order.assignedUntil = assignedUntil
  order.assignTried = [...tried, chosen.id]
  order.assignCheckedAt = now
  await bumpDriver(repo, chosen.id, (s) => s.assigned++, now)
  repo.queueDriverAlert?.(order.id, { driverId: chosen.id, assignedUntil })
  return chosen.id
}
// An assigned driver ran out of time: count the miss and offer the call to the next driver.
// A driver who took another trip meanwhile (a hall call) was busy, not unresponsive.
async function passOn(repo, order, now) {
  if (order.status !== 'pending' || !order.assignedTo || order.assignedUntil > now) return false
  const missed = order.assignedTo
  const driver = await repo.read('drivers', missed)
  const busy = !!driver?.activeOrderId && driver.activeOrderId !== order.id
  if (!busy) await bumpDriver(repo, missed, (s) => s.missed++, now)
  order.assignedTo = ''
  const settings = await repo.read('settings', 'default')
  const { dispatch } = await rulesFor(repo, settings, order)
  await assignNext(repo, order, settings, dispatch, now, missed)
  return true
}
// Lock the calls this driver holds. Every path locks the order before the driver, so do this before
// reading the driver for update.
async function lockHeld(repo, driverId) {
  if (!repo.find || !driverId) return
  const held = await repo.find(
    'orders',
    { status: 'pending', assignedTo: driverId },
    { fields: ['_id'], sort: [['_id', 'asc']], limit: 5 },
  )
  for (const row of held) await repo.read('orders', row._id)
}
// A driver who goes off duty or takes a break cannot answer an offer they still hold. Pass it on
// now, without counting a miss, instead of making the passenger wait out the offer.
async function release(repo, driverId, now) {
  if (!repo.find) return
  const held = await repo.find('orders', { status: 'pending', assignedTo: driverId }, { limit: 5 })
  for (const row of held) {
    const order = decode(await repo.read('orders', row._id))
    if (!order || order.status !== 'pending' || order.assignedTo !== driverId) continue
    await repo.update('orders', order.id, { assignedTo: '', assignedUntil: null })
    order.assignedTo = ''
    order.assignedUntil = null
    const settings = await repo.read('settings', 'default')
    const { dispatch } = await rulesFor(repo, settings, order)
    await assignNext(repo, order, settings, dispatch, now, driverId)
  }
}
/** Whether an unassigned call is due another search. */
function retryDue(order, now) {
  return !(Number.isFinite(order.assignCheckedAt) && now - order.assignCheckedAt < retryMs)
}
// Unassigned calls in assignment mode get another try when someone looks at them, at most every retryMs.
async function retryUnassigned(repo, order, now) {
  if (order.status !== 'pending' || order.assignedTo || !retryDue(order, now)) return false
  const settings = await repo.read('settings', 'default')
  const { dispatch } = await rulesFor(repo, settings, order)
  if (dispatch.mode !== 'assign') return false
  return !!(await assignNext(repo, order, settings, dispatch, now))
}

async function decline(db, uid, input, cloud = undefined) {
  return dispatchTransaction(db, cloud, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user?.driverId)
    // The order before the driver, the same order as accepting and passing on.
    const row = await repo.read('orders', input.id)
    const d = await driverFor(repo, uid, user)
    requireTerms(user)
    const { declineReasons } = await options(repo)
    check(declineReasons.includes(input.reason), '请选择拒单原因', 'INVALID')
    const order = decode(row)
    check(order.passenger !== uid, '参数不正确', 'INVALID')
    const key = order.id + ':' + d._id
    if (await repo.read('declines', key)) return { declined: true }
    check(order.status === 'pending' && order.expiresAt > now, '这单已结束', 'STATE_CHANGED')
    const assigned = order.assignedTo === d._id
    // Only a call this driver could have been offered: their assignment, or one near their last
    // report. Declines exclude the driver from the next round, so other calls are left alone.
    if (!assigned) {
      const live = await repo.read('driverPresence', d._id)
      const settings = await repo.read('settings', 'default')
      const reach = dispatchRadius(settings?.radiusMeters) + 1000
      const near =
        live?.location &&
        live.lastSeenAt >= now - leaseMs &&
        distance(order.pickup, { ...live.location, name: '' }) <= reach
      if (!near) return { declined: true }
    }
    await repo.set('declines', key, {
      orderId: order.id,
      driverId: d._id,
      reason: input.reason,
      assigned,
      createdAt: now,
    })
    await bumpDriver(repo, d._id, (s) => s.declined++, now)
    if (assigned) {
      order.assignedTo = ''
      const settings = await repo.read('settings', 'default')
      const { dispatch } = await rulesFor(repo, settings, order)
      await assignNext(repo, order, settings, dispatch, now)
    }
    return { declined: true }
  })
}
// Timer: pass on calls whose assigned driver did not answer, then try calls nobody holds, so a
// passenger who put the app away still gets a driver who comes on duty.
async function sweepAssignments(db, cloud = undefined) {
  if (!db.staleAssignments) return { passed: 0, assignFailures: 0 }
  const sends = []
  let assignFailures = 0
  const started = Date.now()
  // Leave a connection for the other timer jobs, which share this pool.
  const workers = Math.min(8, Math.max(1, (db.pool?.options?.max || 4) - 1))
  // Read pages until nothing new is due or the time is up. A call that failed stays due: try it once.
  async function drain(nextPage, attempt, event, budget) {
    const seen = new Set()
    let changed = 0
    const inTime = () => Date.now() - started < budget
    while (inTime()) {
      const ids = (await nextPage()).filter((id) => !seen.has(id))
      if (!ids.length) break
      for (const id of ids) seen.add(id)
      const work = async () => {
        while (ids.length && inTime()) if (await processOne(ids.shift(), attempt, event)) changed++
      }
      await Promise.all(Array.from({ length: workers }, work))
    }
    return changed
  }
  async function processOne(id, attempt, event) {
    try {
      return await dispatchTransaction(
        db,
        cloud,
        async (repo, now) => {
          const row = await repo.read('orders', id)
          return row?.status === 'pending' && attempt(repo, decode(row), now)
        },
        sends,
      )
    } catch (error) {
      assignFailures++
      console.error(JSON.stringify({ event, order: id, code: error.code || error.name }))
      return false
    }
  }
  try {
    const passed = await drain(
      () => db.staleAssignments(Date.now(), 200),
      passOn,
      'assign.failed',
      passBudgetMs,
    )
    if (!db.unassignedCalls) return { passed, assignFailures }
    const now = Date.now()
    const retried = await drain(
      () => db.unassignedCalls(Date.now(), now - retryMs, 100),
      retryUnassigned,
      'assign.retry_failed',
      retryBudgetMs,
    )
    return { passed, assignFailures, retried }
  } finally {
    await Promise.all(sends)
  }
}
module.exports = {
  assignNext,
  passOn,
  release,
  lockHeld,
  retryUnassigned,
  retryDue,
  retryMs,
  decline,
  sweepAssignments,
}
