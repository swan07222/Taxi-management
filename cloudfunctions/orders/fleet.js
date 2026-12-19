// @ts-check
const { validPlace, distance } = require('./dispatch')
const { place } = require('./service')
const { check } = require('./errors')
const { driverFor } = require('./session')
const { repository, transact } = require('./repository')

function presenceUpdate(driver, point, now, toPoint, force = false) {
  const changes = {}
  if (force || !driver.lastSeenAt || now - driver.lastSeenAt >= 25000) changes.lastSeenAt = now
  if (
    force ||
    !driver.location ||
    (now - driver.locationUpdatedAt >= 15000 && distance(point, place(driver.location, '')) >= 30)
  ) {
    changes.location = toPoint(point)
    changes.locationUpdatedAt = now
  }
  return changes
}
async function duty(db, uid, { online, location }) {
  check(typeof online === 'boolean')
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    if (!user?.driverId && !online) return {}
    const driver = await driverFor(repo, uid, user)
    check(!driver.activeOrderId && !user.activeOrderId, '请先完成当前订单', 'ACTIVE_ORDER')
    if (online) check(validPlace(location), '请先开启定位', 'INVALID')
    const data = {
      online,
      activeOrderId: '',
      ...(online ? presenceUpdate(driver, location, now, repo.point, true) : {}),
    }
    await repo.update('drivers', driver._id, data)
    return { online }
  })
}
async function report(db, uid, location) {
  check(validPlace(location), '无法定位', 'INVALID')
  return transact(db, async (repo, now) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    check(d.online, '请重新开始接单', 'STATE_CHANGED')
    const patch = presenceUpdate(d, location, now, repo.point)
    if (Object.keys(patch).length) await repo.update('drivers', d._id, patch)
    return {}
  })
}
async function nearby(db, uid, { action, location }) {
  const repo = repository(db)
  const user = await repo.read('users', uid)
  check(user?.status === 'active' && validPlace(location), '参数不正确', 'INVALID')
  const { radiusMeters } = await repo.read('settings', 'default')
  const now = Date.now(),
    cmd = db.command
  const options = {
    near: repo.point(location),
    spherical: true,
    minDistance: 0,
    maxDistance: radiusMeters,
    distanceField: 'meters',
  }
  if (action === 'availability') {
    const { list } = await db
      .collection('drivers')
      .aggregate()
      .geoNear({
        ...options,
        key: 'location',
        query: { status: 'active', online: true, activeOrderId: '', lastSeenAt: cmd.gte(now - 60000) },
      })
      .count('available')
      .end()
    return { available: list[0]?.available || 0 }
  }
  const d = await driverFor(repo, uid, user)
  check(
    d.online && !user.activeOrderId && !d.activeOrderId && d.lastSeenAt >= now - 60000,
    '请刷新接单状态',
    'STATE_CHANGED',
  )
  check(d.location && distance(location, place(d.location, '')) < 250, '请更新司机定位', 'OUT_OF_RANGE')
  const { list } = await db
    .collection('orders')
    .aggregate()
    .geoNear({
      ...options,
      key: 'pickup',
      query: { status: 'pending', expiresAt: cmd.gt(now), passengerOpenid: cmd.neq(uid) },
    })
    .project({ _id: 1, pickupAddress: 1, destinationAddress: 1, meters: 1, createdAt: 1, expiresAt: 1 })
    .end()
  return list.map((row) => ({
    id: row._id,
    pickup: row.pickupAddress,
    destination: row.destinationAddress || '',
    meters: row.meters,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  }))
}
module.exports = { duty, report, nearby, presenceUpdate }
