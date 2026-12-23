const { transact } = require('./core/repository')
const { decode, expire } = require('./core/model')
const { finishDeletion, deleteAccount, removeFiles } = require('./account/deletion')
const { watchTrips } = require('./booking/trips')

// A bounded bulk sweep handles bursts without one transaction per passenger.
// Use individual transactions for isolation if a bad row causes a batch to fail.
async function drain(db, cutoff) {
  let checked = 0
  if (db.expireBatch) {
    try {
      const limit = 250
      for (let batch = 0; batch < 40; batch++) {
        const size = await db.expireBatch(cutoff, limit)
        checked += size
        if (size < limit || Date.now() - cutoff >= 8000) break
      }
      const due = { status: 'pending', expiresAt: db.command.lte(cutoff) }
      let remaining = await db.count('orders', due)
      // The batch only takes calls whose passenger still holds them. Expire the rest one statement
      // at a time instead of leaving them pending forever, then name whatever is still stuck.
      if (remaining && db.expireLeftovers) {
        const repaired = await db.expireLeftovers(cutoff, 100)
        if (repaired.length) {
          checked += repaired.length
          console.warn(JSON.stringify({ event: 'expiry.repaired', orders: repaired.slice(0, 20) }))
          remaining = await db.count('orders', due)
        }
      }
      if (remaining) await reportStuck(db, cutoff)
      return { checked, failed: 0, remaining }
    } catch (err) {
      if (err.code === 'POOL_BUSY' || err.code === '57014') throw err
      console.error(JSON.stringify({ event: 'expiry.batch_failed', code: err.code }))
    }
  }
  return drainIndividually(db, cutoff, checked)
}

// Another request may hold a call that has only just run out; the next run takes it. Name only calls
// that a whole earlier run has already missed.
const stuckAfterMs = 120000
async function reportStuck(db, cutoff) {
  const rows = await db.find(
    'orders',
    { status: 'pending', expiresAt: db.command.lte(cutoff - stuckAfterMs) },
    { fields: ['_id'], sort: [['expiresAt', 'asc']], limit: 20 },
  )
  if (rows.length)
    console.error(JSON.stringify({ event: 'expiry.stuck', orders: rows.map((row) => row._id) }))
}
// A call whose reservations disagree (the passenger or driver points elsewhere) still expires.
// Release only the reservations that point at this call.
async function expireLoose(repo, id, now) {
  const row = await repo.read('orders', id)
  if (row?.status !== 'pending' || row.expiresAt > now) return false
  await repo.update('orders', id, { status: 'expired', expiredAt: now })
  if (await repo.read('offers', id)) await repo.remove('offers', id)
  const user = row.passengerOpenid ? await repo.read('users', row.passengerOpenid) : null
  if (user?.activeOrderId === id) await repo.update('users', user._id, { activeOrderId: '' })
  if (row.driverId) {
    const driver = await repo.read('drivers', row.driverId)
    if (driver?.activeOrderId === id) await repo.update('drivers', row.driverId, { activeOrderId: '' })
    const live = await repo.read('driverPresence', row.driverId)
    if (live?.activeOrderId === id) await repo.update('driverPresence', row.driverId, { activeOrderId: '' })
  }
  return true
}
async function expireOne(db, id) {
  try {
    await transact(db, async (repo, now) => {
      const row = await repo.read('orders', id)
      if (row?.status === 'pending') await expire(repo, decode(row), now)
    })
  } catch (error) {
    if (!error?.business) throw error
    await transact(db, (repo, now) => expireLoose(repo, id, now))
    console.warn(JSON.stringify({ event: 'expiry.repaired', orders: [id] }))
  }
}
// Drain multiple pages without an unbounded fan-out. Successful rows leave the query.
// Skip failures for this invocation only, log them, and let the next timer retry them.
async function drainIndividually(db, cutoff, checked) {
  let failed = 0
  const stuck = []
  for (let page = 0; page < 5; page++) {
    const due = await db.find(
      'orders',
      { status: 'pending', expiresAt: db.command.lte(cutoff) },
      { fields: ['_id'], sort: [['expiresAt', 'asc']], offset: failed, limit: 100 },
    )
    for (let i = 0; i < due.length; i += 10) {
      const ids = due.slice(i, i + 10).map(({ _id }) => _id)
      const results = await Promise.allSettled(ids.map((id) => expireOne(db, id)))
      checked += results.length
      results.forEach((r, k) => {
        if (r.status === 'rejected') stuck.push(ids[k])
      })
      failed += results.filter((r) => r.status === 'rejected').length
    }
    if (due.length < 100) break
  }
  if (stuck.length) console.error(JSON.stringify({ event: 'expiry.stuck', orders: stuck.slice(0, 20) }))
  return { checked, failed }
}
// Every counting window is a minute long.
const rateLimitKeepMs = 3600000
async function sweep(db, storage = undefined) {
  let cleanupFailed = 0
  // Safety first: a failure further down must not hide a trip whose driver went silent.
  let watched = { silentTrips: 0 }
  try {
    watched = await watchTrips(db, transact)
  } catch (error) {
    cleanupFailed++
    console.error(JSON.stringify({ event: 'watch.failed', code: error?.code || error?.name }))
  }
  const result = await drain(db, Date.now())
  if (db.clearExpiredCodes) await db.clearExpiredCodes(Date.now())
  if (db.clearRateLimits) {
    try {
      await db.clearRateLimits(Date.now() - rateLimitKeepMs)
    } catch (error) {
      cleanupFailed++
      console.error(JSON.stringify({ event: 'limits.failed', code: error?.code || error?.name }))
    }
  }
  // Never hold up expiry behind a large deletion. Resume at most two batches per user per tick.
  const pending = await db.find('users', { status: 'deleting' }, { fields: ['_id', 'token'], limit: 5 })
  for (const user of pending) {
    try {
      await finishDeletion(db, user._id, user.token, 2)
    } catch {
      cleanupFailed++
    }
  }
  const deferred = await db.find(
    'users',
    { status: 'erase_pending' },
    { fields: ['_id', 'deletedAt'], limit: 50 },
  )
  for (const row of deferred) {
    try {
      await deleteAccount(db, row._id, storage, row.deletedAt)
    } catch (error) {
      if (error.code !== 'ACTIVE_ORDER') cleanupFailed++
    }
  }
  if (storage && db.claimUploads)
    cleanupFailed += await removeFiles(db, storage, await db.claimUploads(Date.now()))
  return { ...result, cleanupFailed, ...watched }
}
module.exports = { sweep }
