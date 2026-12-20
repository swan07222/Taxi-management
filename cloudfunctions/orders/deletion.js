const { randomUUID } = require('node:crypto')
const { transact } = require('./repository')
const { check } = require('./errors')
const { phoneKey } = require('./sms')
const { active } = require('./dispatch')
const { expire, decode } = require('./service')
const batchSize = 20

// Freeze writes first. A retry or login can finish a partially completed deletion.
// Check the generation in every transaction so a late worker cannot erase a new account.
async function finishDeletion(db, uid, token, batches = Infinity) {
  const targets = { orders: 'passengerOpenid', feedback: 'openid' }
  for (const [table, field] of Object.entries(targets)) {
    while (true) {
      const data = await db.find(table, { [field]: uid }, { fields: ['_id'], limit: batchSize })
      if (!data.length) break
      if (batches-- <= 0) return
      const current = await transact(db, async (repo) => {
        const user = await repo.read('users', uid)
        if (user?.status !== 'deleting' || user.token !== token) return false
        await repo.anonymize(
          table,
          data.map((row) => row._id),
          uid,
        )
        return true
      })
      if (!current) return
    }
  }
  await transact(db, async (repo) => {
    const user = await repo.read('users', uid)
    if (user?.status !== 'deleting' || user.token !== token) return
    if (user.blocked)
      await repo.set('users', uid, {
        status: 'blocked',
        role: 'passenger',
        phone: '',
        driverId: '',
        applicationId: '',
        activeOrderId: '',
        createdAt: user.createdAt,
        deletedAt: user.deletedAt,
      })
    else await repo.remove('users', uid)
  })
}

async function deleteAccount(db, uid) {
  const token = await transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user, '账号不存在', 'INVALID')
    if (user.status === 'deleting') return user.token
    if (user.activeOrderId) {
      const order = await expire(repo, decode(await repo.read('orders', user.activeOrderId)), now)
      check(!active(order), '请先完成或取消当前叫车', 'ACTIVE_ORDER')
    }
    const driverId = user.driverId || user.applicationId
    if (driverId) {
      const driver = await repo.read('drivers', driverId)
      check(!driver?.activeOrderId, '请先完成当前订单', 'ACTIVE_ORDER')
      check(!driver || driver.boundOpenid === uid, '司机账号不一致', 'STATE_CHANGED')
      if (await repo.read('driverPresence', driverId)) await repo.remove('driverPresence', driverId)
      if (driver)
        await repo.set('drivers', driverId, {
          status: 'deleted',
          name: '已注销',
          // The phone index is unique, including empty strings. Never reuse a shared blank.
          phone: 'deleted:' + driverId,
          plate: '',
          vehicleModel: '',
          createdAt: driver.createdAt || now,
          boundOpenid: '',
          online: false,
          deletedAt: now,
        })
    }
    if (user.phone) {
      const key = phoneKey(user.phone)
      const binding = await repo.read('smsPhones', key)
      if (binding?.boundTo === uid) await repo.update('smsPhones', key, { boundTo: '' })
    }
    if (await repo.read('smsCodes', uid)) await repo.remove('smsCodes', uid)
    const token = randomUUID()
    await repo.set('users', uid, {
      status: 'deleting',
      token,
      blocked: user.status === 'blocked',
      createdAt: user.createdAt || now,
      deletedAt: now,
    })
    return token
  })
  await finishDeletion(db, uid, token)
  return { deleted: true }
}
module.exports = { deleteAccount, finishDeletion }
