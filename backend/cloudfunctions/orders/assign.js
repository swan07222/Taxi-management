// @ts-check
// 指派 mode: the server offers each call to one driver at a time, best ranked first. A driver who
// declines or does not answer in time is skipped and the call passes to the next one.
const { leaseMs } = require('./contracts')
const { dispatchRadius } = require('./dispatch')
const { rank } = require('./areas')
const { check } = require('./errors')
const { transact } = require('./repository')
const { driverFor } = require('./drivers')
const { requireTerms } = require('./terms')
const { bumpDriver } = require('./scores')
const { options, rulesFor } = require('./config')

/** Choose the next driver for a pending call. Returns the driver id or ''. */
async function assignNext(repo, order, settings, rules, now) {
  if (rules.mode !== 'assign' || order.status !== 'pending' || order.expiresAt <= now) return ''
  const tried = Array.isArray(order.assignTried) ? order.assignTried : []
  const radius = dispatchRadius(settings?.radiusMeters)
  const rows = repo.candidates
    ? await repo.candidates(order.pickup, radius, now - leaseMs, tried, order.passenger)
    : []
  const list = rows
    .filter((row) => !row.areaId || !order.areaId || row.areaId === order.areaId)
    .map((row) => ({
      id: row._id,
      meters: row.meters,
      score: Number.isFinite(row.score) ? row.score : 100,
      idleMinutes: row.since ? (now - row.since) / 60000 : 60,
    }))
  const best = rank(list, rules, radius)[0]
  if (!best) {
    if (order.assignedTo) await repo.update('orders', order.id, { assignedTo: '', assignedUntil: null })
    return ''
  }
  const assignedUntil = Math.min(order.expiresAt, now + rules.assignSeconds * 1000)
  await repo.update('orders', order.id, {
    assignedTo: best.id,
    assignedUntil,
    assignTried: [...tried, best.id],
  })
  order.assignedTo = best.id
  order.assignedUntil = assignedUntil
  order.assignTried = [...tried, best.id]
  await bumpDriver(repo, best.id, (s) => s.assigned++, now)
  return best.id
}
// An assigned driver ran out of time: count the miss and offer the call to the next driver.
async function passOn(repo, order, now) {
  if (order.status !== 'pending' || !order.assignedTo || order.assignedUntil > now) return false
  const missed = order.assignedTo
  await bumpDriver(repo, missed, (s) => s.missed++, now)
  order.assignedTo = ''
  const settings = await repo.read('settings', 'default')
  const { dispatch } = await rulesFor(repo, settings, order.areaId)
  await assignNext(repo, order, settings, dispatch, now)
  return true
}
// Unassigned calls in assignment mode get another try whenever someone looks at them.
async function retryUnassigned(repo, order, now) {
  if (order.status !== 'pending' || order.assignedTo) return false
  const settings = await repo.read('settings', 'default')
  const { dispatch } = await rulesFor(repo, settings, order.areaId)
  if (dispatch.mode !== 'assign') return false
  return !!(await assignNext(repo, order, settings, dispatch, now))
}

async function decline(db, uid, input) {
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    const d = await driverFor(repo, uid, user)
    requireTerms(user)
    const { declineReasons } = await options(repo)
    check(declineReasons.includes(input.reason), '请选择拒单原因', 'INVALID')
    const { decode } = require('./service')
    const order = decode(await repo.read('orders', input.id))
    check(order.passenger !== uid, '参数不正确', 'INVALID')
    const key = order.id + ':' + d._id
    if (await repo.read('declines', key)) return { declined: true }
    check(order.status === 'pending' && order.expiresAt > now, '这单已结束', 'STATE_CHANGED')
    const assigned = order.assignedTo === d._id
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
      const { dispatch } = await rulesFor(repo, settings, order.areaId)
      await assignNext(repo, order, settings, dispatch, now)
    }
    return { declined: true }
  })
}
// Timer: pass on calls whose assigned driver did not answer, then try calls nobody holds.
async function sweepAssignments(db) {
  if (!db.staleAssignments) return { passed: 0 }
  const ids = await db.staleAssignments(Date.now(), 200)
  let passed = 0
  for (const id of ids) {
    try {
      await transact(db, async (repo, now) => {
        const { decode } = require('./service')
        const row = await repo.read('orders', id)
        if (row?.status === 'pending' && (await passOn(repo, decode(row), now))) passed++
      })
    } catch (error) {
      console.error(JSON.stringify({ event: 'assign.failed', code: error.code || error.name }))
    }
  }
  return { passed }
}
module.exports = { assignNext, passOn, retryUnassigned, decline, sweepAssignments }
