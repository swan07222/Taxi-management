// @ts-check
const { leaseMs } = require('./contracts')
const { validPlace, distance, dispatchRadius } = require('./dispatch')
const { place, decode } = require('./model')
const { requireTerms } = require('./terms')
const { check } = require('./errors')
const { driverFor, requirePapers } = require('./drivers')
const { transact } = require('./repository')
const { estimate, roadFactor } = require('./fare')
const { rulesFor } = require('./config')
const { record, fatigue, ruleOf } = require('./trips')
const { release } = require('./assign')

function presenceUpdate(driver, point, now, toPoint, force = false) {
  const changes = {}
  if (force || !driver.lastSeenAt || now - driver.lastSeenAt >= 20000) changes.lastSeenAt = now
  if (
    force ||
    !driver.location ||
    (now - (driver.locationUpdatedAt || 0) >= 9500 && distance(point, place(driver.location, '')) >= 30)
  ) {
    changes.location = toPoint(point)
    changes.locationUpdatedAt = now
  }
  if (changes.location !== undefined) changes.lastSeenAt = now
  return changes
}
async function duty(db, uid, { online, location }) {
  check(typeof online === 'boolean')
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    if (!user?.driverId && !online) return {}
    const driver = await driverFor(repo, uid, user)
    check(!driver.activeOrderId && !user.activeOrderId, '请先完成当前订单', 'ACTIVE_ORDER')
    if (online) requireTerms(user)
    if (online) requirePapers(driver, now)
    if (online) check(validPlace(location), '请先开启定位', 'INVALID')
    await repo.update('drivers', driver._id, {
      online,
      paused: false,
      activeOrderId: '',
      onlineSince: online ? (driver.online && driver.onlineSince) || now : null,
    })
    if (online)
      await repo.set('driverPresence', driver._id, {
        online: true,
        status: 'active',
        activeOrderId: '',
        plate: driver.plate,
        ...presenceUpdate({}, location, now, repo.point, true),
      })
    else {
      if (await repo.read('driverPresence', driver._id)) await repo.remove('driverPresence', driver._id)
      await release(repo, driver._id, now)
    }
    return { online }
  })
}
async function report(db, uid, location) {
  check(validPlace(location), '无法定位', 'INVALID')
  return transact(db, async (repo, now) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    check(d.online, '请重新开始接单', 'STATE_CHANGED')
    const live = await repo.read('driverPresence', d._id)
    const patch = presenceUpdate(live || {}, location, now, repo.point, !live)
    if (!live)
      await repo.set('driverPresence', d._id, {
        online: !d.paused,
        status: 'active',
        plate: d.plate,
        activeOrderId: d.activeOrderId || '',
        ...patch,
      })
    else if (Object.keys(patch).length) await repo.update('driverPresence', d._id, patch)
    // A running trip records its route from the same reports.
    if (d.activeOrderId) {
      const row = await repo.read('orders', d.activeOrderId)
      if (row?.driverId === d._id) await record(repo, decode(row), location, now)
    }
    const tired = await fatigue(repo, d, now)
    return {
      alertActive: !!(live?.alertUntil > now && !d.activeOrderId),
      activeOrder: !!d.activeOrderId,
      ...(tired ? { fatigue: true } : {}),
    }
  })
}
async function nearby(db, uid, { action, location }) {
  const repo = db
  const user = await repo.read('users', uid)
  check(user?.status === 'active' && validPlace(location), '参数不正确', 'INVALID')
  check(user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
  requireTerms(user)
  const radiusMeters = dispatchRadius((await repo.read('settings', 'default'))?.radiusMeters)
  check(radiusMeters > 0, '接单范围未配置', 'INVALID')
  const now = Date.now()
  if (action === 'availability') {
    const [row] = await db.nearby(true, location, radiusMeters, now - leaseMs, uid)
    return { available: row?.available || 0 }
  }
  const d = await driverFor(repo, uid, user)
  requirePapers(d, now)
  const live = await repo.read('driverPresence', d._id)
  check(
    d.online && !user.activeOrderId && !d.activeOrderId && live?.lastSeenAt >= now - leaseMs,
    '请刷新接单状态',
    'STATE_CHANGED',
  )
  check(live.location && distance(location, place(live.location, '')) < 250, '请更新司机定位', 'OUT_OF_RANGE')
  // On a break, or with offers stopped by staff, the driver keeps reporting location but gets no calls.
  if (d.paused || d.dispatchEnabled === false) return []
  const settings = await repo.read('settings', 'default')
  // Each call follows the dispatch mode of its own area, as create and accept do: in 指派 mode
  // a driver sees only the call offered to them, in 抢单 mode every call nobody else holds.
  const rules = new Map()
  const rulesOf = async (key) => {
    if (!rules.has(key)) rules.set(key, await rulesFor(repo, settings, key))
    return rules.get(key)
  }
  const visible = async (row) => {
    const mine = row.assignedTo === d._id && row.assignedUntil > now
    if ((await rulesOf(row.areaId || '')).dispatch.mode === 'assign') return mine
    // A lapsed assignment no longer holds the call.
    return !row.assignedTo || row.assignedTo === d._id || !(row.assignedUntil > now)
  }
  let list = await db.nearby(false, location, radiusMeters, now, uid, d._id, false)
  // A full page of open calls could push out the one assigned to this driver. Fetch it separately.
  if (list.length >= 50) {
    const assigned = await db.nearby(false, location, radiusMeters, now, uid, d._id, true)
    const seen = new Set(list.map((row) => row._id))
    list = [...assigned.filter((row) => !seen.has(row._id)), ...list]
  }
  const offers = []
  for (const row of list) {
    if (d.areaId && row.areaId && row.areaId !== d.areaId) continue
    if (!(await visible(row))) continue
    const key = row.areaId || ''
    /** @type {import('../../../shared/contracts/orders').Offer} */
    const offer = {
      id: row._id,
      pickup: row.pickupAddress,
      destination: row.destinationAddress || '',
      location: coordinates(row.pickup),
      meters: row.meters,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    }
    if (row.estimateMeters > 0)
      offer.estimate = {
        meters: row.estimateMeters,
        fare: estimate(ruleOf(row, (await rulesOf(key)).fare), row.estimateMeters / roadFactor, row.createdAt)
          .total,
      }
    if (row.note) offer.note = row.note
    if (row.assignedTo === d._id && row.assignedUntil > now) {
      offer.assignedUntil = row.assignedUntil
      offer.answerSeconds = (await rulesOf(row.areaId || '')).dispatch.assignSeconds
    }
    offers.push(offer)
  }
  return offers
}
function coordinates(point) {
  const { latitude, longitude } = place(point, '')
  return { latitude, longitude }
}
// 休息: stay on duty, keep reporting location, leave the dispatch pool until resumed.
async function pause(db, uid, { paused }) {
  check(typeof paused === 'boolean', '参数不正确', 'INVALID')
  return transact(db, async (repo, now) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    check(d.online, '请先开始接单', 'STATE_CHANGED')
    check(!d.activeOrderId, '请先完成当前订单', 'ACTIVE_ORDER')
    if (!paused) requirePapers(d, now)
    await repo.update('drivers', d._id, { paused })
    const live = await repo.read('driverPresence', d._id)
    if (live)
      await repo.update('driverPresence', d._id, { online: !paused, ...(paused ? { alertUntil: null } : {}) })
    if (paused) await release(repo, d._id, now)
    return { paused }
  })
}
async function driverAlert(db, uid) {
  return transact(db, async (repo, now) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    const p = await repo.read('driverPresence', d._id)
    check(d.online && !d.paused && !d.activeOrderId && p?.lastSeenAt >= now - leaseMs, '请先开始接单')
    check(
      process.env.DRIVER_TEMPLATE_ID && process.env.DRIVER_TEMPLATE_FIELD,
      '司机提醒尚未配置',
      'NOT_CONFIGURED',
    )
    await repo.update('driverPresence', d._id, { alertUntil: now + 3600000 })
    return {}
  })
}

module.exports = { duty, report, nearby, presenceUpdate, driverAlert, pause }
