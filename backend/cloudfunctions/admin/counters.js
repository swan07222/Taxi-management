// @ts-check
// Driver and passenger counters changed by staff decisions. Same shapes as the orders service keeps.
const { passengerDefaults, stats, serviceScore, complaintFlag } = require('./quality')

async function bumpDriver(tx, driverId, change, now, extra = {}) {
  if (!driverId) return
  const d = await tx.read('drivers', driverId)
  if (!d) return
  const s = stats(d.stats)
  change(s)
  await tx.update('drivers', driverId, { stats: s, score: serviceScore(s, now), ...extra })
}
/** Counts complaints upheld against a passenger and flags the account at the threshold. */
async function bumpPassenger(tx, uid, change) {
  if (!uid) return
  const u = await tx.read('users', uid)
  if (!u) return
  const s = { ...passengerDefaults, ...(u.stats || {}) }
  change(s)
  await tx.update('users', uid, { stats: s, ...(s.complaints >= complaintFlag ? { flagged: true } : {}) })
}
module.exports = { bumpDriver, bumpPassenger, passengerDefaults }
