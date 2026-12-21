const { randomUUID } = require('node:crypto')
const { transact } = require('./repository')
const { check } = require('./errors')
const { phoneKey } = require('./sms')
const { active } = require('./dispatch')
const { expire, decode } = require('./model')
const batchSize = 20

// Freeze writes first. A retry or login can finish a partially completed deletion.
// Check the generation in every transaction so a late worker cannot erase a new account.
async function finishDeletion(db, uid, token, batches = Infinity) {
  const targets = [
    ['orders', 'orders', 'passengerOpenid'],
    ['feedback', 'feedback', 'openid'],
    ['ratings', 'ratings', 'passengerOpenid'],
    ['tickets', 'tickets', 'fromOpenid'],
    ['ticketsAbout', 'tickets', 'passengerOpenid'],
    ['alerts', 'alerts', 'passengerOpenid'],
  ]
  for (const [target, table, field] of targets) {
    while (true) {
      const data = await db.find(table, { [field]: uid }, { fields: ['_id'], limit: batchSize })
      if (!data.length) break
      if (batches-- <= 0) return
      const current = await transact(db, async (repo) => {
        const user = await repo.read('users', uid)
        if (user?.status !== 'deleting' || user.token !== token) return false
        await repo.anonymize(
          target,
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
    // A blocked account keeps only its restriction markers (blocked, flagged) so the person cannot
    // return under the same WeChat identity. Everything else about them is erased.
    if (user.blocked)
      await repo.set('users', uid, {
        status: 'blocked',
        role: 'passenger',
        phone: '',
        driverId: '',
        applicationId: '',
        activeOrderId: '',
        nickname: null,
        stats: null,
        flagged: user.flagged === true,
        createdAt: user.createdAt,
        deletedAt: user.deletedAt,
      })
    else await repo.remove('users', uid)
  })
}

// Cloud storage file IDs held by a driver record: papers, papers waiting for review and the avatar.
function driverFiles(driver) {
  const ids = [
    ...Object.values(driver?.photos || {}),
    ...Object.values(driver?.changes?.photos || {}),
    driver?.avatar,
  ]
  return [...new Set(ids.filter((id) => typeof id === 'string' && id.startsWith('cloud://')))]
}
// Delete after commit. A storage failure never undoes the account deletion; the IDs are logged
// for a manual cleanup instead.
async function removeFiles(storage, files) {
  if (!files.length) return
  if (typeof storage?.deleteFile !== 'function') {
    console.warn(JSON.stringify({ event: 'deletion.files_queued', files }))
    return
  }
  try {
    const { fileList = [] } = (await storage.deleteFile({ fileList: files })) || {}
    const failed = fileList.filter((f) => f.status !== 0).map((f) => f.fileID)
    if (failed.length) console.error(JSON.stringify({ event: 'deletion.files_failed', files: failed }))
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'deletion.files_failed', files, reason: error?.errCode || error?.name }),
    )
  }
}

async function deleteAccount(db, uid, storage = undefined) {
  let files = []
  const token = await transact(db, async (repo, now) => {
    files = []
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
      if (driver) {
        files = driverFiles(driver)
        // repo.set keeps columns it is not given, so name every personal column explicitly.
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
          paused: false,
          deletedAt: now,
          photos: null,
          changes: null,
          changedAt: null,
          changeReason: null,
          faceCheck: null,
          expiry: null,
          seats: null,
          avatar: null,
          tags: null,
          stats: null,
          score: 100,
          areaId: '',
          onlineSince: null,
          lastTripAt: null,
          fatigueAlertAt: null,
        })
      }
    }
    if (user.phone) {
      const key = phoneKey(user.phone)
      const binding = await repo.read('smsPhones', key)
      if (binding?.boundTo === uid) await repo.update('smsPhones', key, { boundTo: '' })
    }
    if (await repo.read('smsCodes', uid)) await repo.remove('smsCodes', uid)
    // Kept outside backups so a restore can erase this account again (see maintenance-worker).
    await repo.add('deletionLog', uid, { requestedAt: now })
    const token = randomUUID()
    await repo.set('users', uid, {
      status: 'deleting',
      token,
      blocked: user.status === 'blocked',
      flagged: user.flagged === true,
      nickname: null,
      stats: null,
      createdAt: user.createdAt || now,
      deletedAt: now,
    })
    return token
  })
  await removeFiles(storage, files)
  await finishDeletion(db, uid, token)
  return { deleted: true }
}
module.exports = { deleteAccount, finishDeletion, driverFiles }
