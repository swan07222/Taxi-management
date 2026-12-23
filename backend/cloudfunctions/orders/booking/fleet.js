// @ts-check
const { leaseMs, driftMeters } = require('../shared/contracts')
const { validPlace, distance, dispatchRadius, serves } = require('../shared/dispatch')
const { place } = require('../shared/records.cjs')
const { decode } = require('../core/model')
const { requireTerms } = require('../core/terms')
const { check } = require('../core/errors')
const { driverFor, requirePapers } = require('../account/drivers')
const { transact } = require('../core/repository')
const { estimate, roadFactor } = require('../shared/fare')
const { announcementFor } = require('../account/session')
const { offerRules, rulesAt, dispatchRules } = require('../core/config')
const { record, fatigue, ruleOf, shiftEnded } = require('./trips')
const { dispatchTransaction } = require('../notify/notifications')
const { release, lockHeld } = require('./assign')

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
async function duty(db, uid, { online, location }, cloud = undefined) {
  check(typeof online === 'boolean')
  return dispatchTransaction(db, cloud, async (repo, now) => {
    const user = await repo.read('users', uid)
    if (!user?.driverId && !online) return {}
    if (!online) await lockHeld(repo, user.driverId)
    const driver = await driverFor(repo, uid, user)
    check(!driver.activeOrderId && !user.activeOrderId, '请先完成当前订单', 'ACTIVE_ORDER')
    if (online) requireTerms(user)
    if (online) requirePapers(driver, now)
    if (online) check(validPlace(location), '请先开启定位', 'INVALID')
    const before = await repo.read('driverPresence', driver._id)
    const continuing = driver.online && driver.onlineSince && !shiftEnded(driver, before, now)
    await repo.update('drivers', driver._id, {
      online,
      paused: false,
      activeOrderId: '',
      onlineSince: online ? (continuing ? driver.onlineSince : now) : null,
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
      if (before) await repo.remove('driverPresence', driver._id)
      await release(repo, driver._id, now)
    }
    return { online }
  })
}
async function report(db, uid, location) {
  check(validPlace(location), '无法定位', 'INVALID')
  // Order actions lock the order before the driver. Lock a running trip first here too, so a report
  // cannot deadlock with a passenger cancel. The unlocked reads only say which order to lock.
  const known = await db.read('users', uid)
  const ahead = known?.driverId ? (await db.read('drivers', known.driverId))?.activeOrderId || '' : ''
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    const early = ahead ? await repo.read('orders', ahead) : null
    const d = await driverFor(repo, uid, user)
    check(d.online, '请重新开始接单', 'STATE_CHANGED')
    const live = await repo.read('driverPresence', d._id)
    if (d.onlineSince && shiftEnded(d, live, now)) {
      d.onlineSince = now
      await repo.update('drivers', d._id, { onlineSince: now })
    }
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
      const row = d.activeOrderId === ahead ? early : await repo.read('orders', d.activeOrderId)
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
  const settings = await repo.read('settings', 'default')
  const radiusMeters = dispatchRadius(settings?.radiusMeters)
  check(radiusMeters > 0, '接单范围未配置', 'INVALID')
  const now = Date.now()
  if (action === 'availability') {
    const [row] = await db.nearby(true, location, radiusMeters, now - leaseMs, uid)
    const { area, zone } = await rulesAt(repo, settings, location)
    return {
      available: row?.available || 0,
      announcement: await announcementFor(repo, settings, 'passenger', [area?._id, zone?._id], now),
    }
  }
  const d = await driverFor(repo, uid, user)
  requirePapers(d, now)
  const live = await repo.read('driverPresence', d._id)
  check(
    d.online && !user.activeOrderId && !d.activeOrderId && live?.lastSeenAt >= now - leaseMs,
    '请刷新接单状态',
    'STATE_CHANGED',
  )
  check(
    live.location && distance(location, place(live.location, '')) < driftMeters(live.lastSeenAt, now),
    '请更新司机定位',
    'OUT_OF_RANGE',
  )
  // On a break, or with offers stopped by staff, the driver keeps reporting location but gets no calls.
  if (d.paused || d.dispatchEnabled === false) return []
  const mode = dispatchRules(settings, null).mode
  const offersNear = (assignedOnly) =>
    db.nearby(false, location, radiusMeters, now, uid, d._id, assignedOnly, d.areaId || '', mode)
  let list = await offersNear(false)
  // A full page of open calls could push out the one assigned to this driver. Fetch it separately.
  if (list.length >= 50) {
    const assigned = await offersNear(true)
    const seen = new Set(list.map((row) => row._id))
    list = [...assigned.filter((row) => !seen.has(row._id)), ...list]
  }
  const calls = list.filter((row) => serves(d.areaId, row))
  const rulesOf = await offerRules(repo, settings, calls)
  const offers = []
  for (const row of calls) {
    const { dispatch, fare } = rulesOf(row)
    const mine = row.assignedTo === d._id && row.assignedUntil > now
    if (dispatch.mode === 'assign') {
      if (!mine) continue
    } else if (row.assignedTo && row.assignedTo !== d._id && row.assignedUntil > now) continue
    /** @type {import('../../../../shared/contracts/orders').Offer} */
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
        fare: estimate(ruleOf(row, fare), row.estimateMeters / roadFactor, row.createdAt).total,
      }
    if (row.note) offer.note = row.note
    if (mine) {
      offer.assignedUntil = row.assignedUntil
      offer.answerSeconds = dispatch.assignSeconds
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
async function pause(db, uid, { paused }, cloud = undefined) {
  check(typeof paused === 'boolean', '参数不正确', 'INVALID')
  return dispatchTransaction(db, cloud, async (repo, now) => {
    const user = await repo.read('users', uid)
    if (paused) await lockHeld(repo, user?.driverId)
    const d = await driverFor(repo, uid, user)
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
