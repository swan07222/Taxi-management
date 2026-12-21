// @ts-check
// Driver and passenger counters. Call inside the transaction that changed the order.
const { stats, serviceScore } = require('./quality')

/**
 * @param {*} repo
 * @param {string} driverId
 * @param {(s: import('../../../shared/domain/quality').DriverStats) => void} change
 * @param {number} now
 */
async function bumpDriver(repo, driverId, change, now, extra = {}) {
  if (!driverId) return
  const d = await repo.read('drivers', driverId)
  if (!d) return
  const s = stats(d.stats)
  change(s)
  await repo.update('drivers', driverId, { stats: s, score: serviceScore(s, now), ...extra })
}
const passengerDefaults = { orders: 0, completed: 0, cancelled: 0, complaints: 0 }
/** @param {*} repo @param {string} uid @param {(s: typeof passengerDefaults) => void} change */
async function bumpPassenger(repo, uid, change, extra = {}) {
  if (!uid) return
  const u = await repo.read('users', uid)
  if (!u) return
  const s = { ...passengerDefaults, ...(u.stats || {}) }
  change(s)
  await repo.update('users', uid, { stats: s, ...extra })
}
async function raise(repo, alert) {
  await repo.insert('alerts', { handled: false, ...alert })
}
module.exports = { bumpDriver, bumpPassenger, passengerDefaults, raise }
