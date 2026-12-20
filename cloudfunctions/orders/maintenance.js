const { transact } = require('./repository')
const { decode, expire } = require('./service')
const { finishDeletion } = require('./deletion')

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
      const remaining = await db.count('orders', { status: 'pending', expiresAt: db.command.lte(cutoff) })
      return { checked, failed: 0, remaining }
    } catch (err) {
      if (err.code === 'POOL_BUSY' || err.code === '57014') throw err
      console.error(JSON.stringify({ event: 'expiry.batch_failed', code: err.code }))
    }
  }
  return drainIndividually(db, cutoff, checked)
}

// Drain multiple pages without an unbounded fan-out. Successful rows leave the query.
// Skip failures for this invocation only, then let the next timer retry them.
async function drainIndividually(db, cutoff, checked) {
  let failed = 0
  for (let page = 0; page < 5; page++) {
    const due = await db.find(
      'orders',
      { status: 'pending', expiresAt: db.command.lte(cutoff) },
      { fields: ['_id'], sort: [['expiresAt', 'asc']], offset: failed, limit: 100 },
    )
    for (let i = 0; i < due.length; i += 10) {
      const results = await Promise.allSettled(
        due.slice(i, i + 10).map(({ _id }) =>
          transact(db, async (repo, now) => {
            const row = await repo.read('orders', _id)
            if (row?.status === 'pending') await expire(repo, decode(row), now)
          }),
        ),
      )
      checked += results.length
      failed += results.filter((r) => r.status === 'rejected').length
    }
    if (due.length < 100) break
  }
  return { checked, failed }
}
async function sweep(db) {
  const result = await drain(db, Date.now())
  let cleanupFailed = 0
  if (db.clearExpiredCodes) await db.clearExpiredCodes(Date.now())
  // Never hold up expiry behind a large deletion. Resume at most two batches per user per tick.
  const pending = await db.find('users', { status: 'deleting' }, { fields: ['_id', 'token'], limit: 5 })
  for (const user of pending) {
    try {
      await finishDeletion(db, user._id, user.token, 2)
    } catch {
      cleanupFailed++
    }
  }
  return { ...result, cleanupFailed }
}
module.exports = { sweep }
