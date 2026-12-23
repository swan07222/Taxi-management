// @ts-check
// 黑名单: a passenger's own list of drivers who are never offered or assigned their calls.
const { byIds } = require('../shared/records.cjs')
const { check } = require('../core/errors')
const { transact } = require('../core/repository')
const { member } = require('../account/account')

const maxBlocks = 50
const blockId = (passenger, driver) => passenger + ':' + driver

// True when `passenger` has put `driverId` on their list. Dispatch, assignment and acceptance all
// ask this, so a blocked driver cannot take the call by any route.
async function isBlocked(repo, passenger, driverId) {
  if (!passenger || !driverId) return false
  return !!(await repo.read('driverBlocks', blockId(passenger, driverId)))
}

// Block the driver of one of the passenger's own trips. The trip is the only way to name a driver,
// so a passenger can block only someone they have actually been matched with. Repeating it is fine.
async function blockDriver(db, uid, { id }) {
  await member(db, uid)
  let driverId = ''
  await transact(db, async (repo, now) => {
    const order = await repo.read('orders', id)
    check(order?.passengerOpenid === uid && order.driverId, '只能拉黑接过您订单的司机', 'FORBIDDEN')
    driverId = order.driverId
    const key = blockId(uid, driverId)
    if (await repo.read('driverBlocks', key)) return
    const rows = await repo.find(
      'driverBlocks',
      { passengerOpenid: uid },
      { fields: ['_id'], limit: maxBlocks },
    )
    check(rows.length < maxBlocks, '黑名单已满，请先移除不需要的司机', 'INVALID')
    await repo.add('driverBlocks', key, {
      passengerOpenid: uid,
      driverId: order.driverId,
      createdAt: now,
    })
  })
  return { blocked: true, driverId }
}

async function unblockDriver(db, uid, { driverId }) {
  await member(db, uid)
  await transact(db, async (repo) => {
    const key = blockId(uid, driverId)
    if (await repo.read('driverBlocks', key)) await repo.remove('driverBlocks', key)
  })
  return { removed: true }
}

// The list shows what the passenger already saw on the trip: the driver's name and plate.
async function blocklist(db, uid) {
  await member(db, uid)
  const rows = await db.find(
    'driverBlocks',
    { passengerOpenid: uid },
    { sort: [['createdAt', 'desc']], limit: maxBlocks },
  )
  const drivers = await byIds(
    db,
    'drivers',
    rows.map((row) => row.driverId),
    ['_id', 'name', 'plate'],
  )
  return rows.map((row) => {
    const driver = drivers.get(row.driverId)
    return {
      id: row.driverId,
      name: driver?.name || '司机',
      plate: driver?.plate || '',
      createdAt: row.createdAt,
    }
  })
}

module.exports = { isBlocked, blockDriver, unblockDriver, blocklist }
