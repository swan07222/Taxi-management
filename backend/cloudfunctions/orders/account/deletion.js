const { randomUUID } = require('node:crypto')
const { transact } = require('../core/repository')
const { check } = require('../core/errors')
const { phoneKey } = require('./sms')
const { active } = require('../shared/dispatch')
const { expire, decode } = require('../core/model')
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
    // A kept restriction marker must not keep the person's driver blacklist.
    for (const row of await repo.find(
      'driverBlocks',
      { passengerOpenid: uid },
      { fields: ['_id'], limit: 100 },
    ))
      await repo.remove('driverBlocks', row._id)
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

// The storage SDK's code for a file that does not exist: an upload that was reserved but never sent.
const missingFile = -503003
// Only IDs claimed from the ownership ledger are ever sent to privileged storage.
async function removeFiles(db, storage, files) {
  if (!files.length || !storage?.deleteFile) return 0
  let remaining = files.length
  for (let i = 0; i < files.length; i += 30) {
    const batch = files.slice(i, i + 30)
    try {
      const { fileList = [] } = await storage.deleteFile({ fileList: batch })
      for (const entry of fileList) {
        if ((entry.status === 0 || entry.status === missingFile) && batch.includes(entry.fileID)) {
          await db.remove('uploads', entry.fileID)
          remaining--
        }
      }
    } catch {
      // Claims expire so the timer retries after an outage or a crash.
    }
  }
  if (remaining) console.warn(JSON.stringify({ event: 'deletion.files_pending', count: remaining }))
  return remaining
}

async function deleteAccount(db, uid, storage = undefined, replayAt = undefined) {
  let files = []
  const token = await transact(db, async (repo, now) => {
    files = []
    const user = await repo.read('users', uid)
    // A stale sweep can run after another worker finishes and the identity registers again.
    if (replayAt !== undefined && (!user || user.createdAt > replayAt)) return null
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
        await repo.eraseDriverSos(driverId, uid)
        await repo.eraseDriverPosts(driverId)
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
    files = await repo.detachUploads(uid, now)
    await repo.recordDeletion(uid, replayAt ?? now)
    const token = randomUUID()
    await repo.set('users', uid, {
      status: 'deleting',
      token,
      blocked: user.status === 'blocked' || user.blocked === true,
      flagged: user.flagged === true,
      nickname: null,
      stats: null,
      createdAt: user.createdAt || now,
      deletedAt: now,
    })
    return token
  })
  if (!token) return { deleted: false }
  await removeFiles(db, storage, files)
  await finishDeletion(db, uid, token)
  return { deleted: true }
}
module.exports = { deleteAccount, finishDeletion, removeFiles }
