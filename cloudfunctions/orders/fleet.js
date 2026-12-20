// @ts-check
const { leaseMs } = require('./contracts')
const { validPlace, distance, dispatchRadius } = require('./dispatch')
const { place } = require('./service')
const { requireTerms } = require('./terms')
const { check } = require('./errors')
const { driverFor } = require('./drivers')
const { transact } = require('./repository')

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
    if (online) check(validPlace(location), '请先开启定位', 'INVALID')
    await repo.update('drivers', driver._id, { online, activeOrderId: '' })
    if (online)
      await repo.set('driverPresence', driver._id, {
        online: true,
        status: 'active',
        activeOrderId: '',
        plate: driver.plate,
        ...presenceUpdate({}, location, now, repo.point, true),
      })
    else if (await repo.read('driverPresence', driver._id)) await repo.remove('driverPresence', driver._id)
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
        online: true,
        status: 'active',
        plate: d.plate,
        activeOrderId: d.activeOrderId || '',
        ...patch,
      })
    else if (Object.keys(patch).length) await repo.update('driverPresence', d._id, patch)
    return { alertActive: !!(live?.alertUntil > now && !d.activeOrderId) }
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
  const live = await repo.read('driverPresence', d._id)
  check(
    d.online && !user.activeOrderId && !d.activeOrderId && live?.lastSeenAt >= now - leaseMs,
    '请刷新接单状态',
    'STATE_CHANGED',
  )
  check(live.location && distance(location, place(live.location, '')) < 250, '请更新司机定位', 'OUT_OF_RANGE')
  const list = await db.nearby(false, location, radiusMeters, now, uid)
  return list.map((row) => ({
    id: row._id,
    pickup: row.pickupAddress,
    destination: row.destinationAddress || '',
    location: coordinates(row.pickup),
    meters: row.meters,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  }))
}
function coordinates(point) {
  const { latitude, longitude } = place(point, '')
  return { latitude, longitude }
}
async function driverAlert(db, uid) {
  return transact(db, async (repo, now) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    const p = await repo.read('driverPresence', d._id)
    check(d.online && !d.activeOrderId && p?.lastSeenAt >= now - leaseMs, '请先开始接单')
    check(
      process.env.DRIVER_TEMPLATE_ID && process.env.DRIVER_TEMPLATE_FIELD,
      '司机提醒尚未配置',
      'NOT_CONFIGURED',
    )
    await repo.update('driverPresence', d._id, { alertUntil: now + 3600000 })
    return {}
  })
}

module.exports = { duty, report, nearby, presenceUpdate, driverAlert }
