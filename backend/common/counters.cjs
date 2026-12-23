// @ts-check
// Driver and passenger counters behind the service score. Call inside the transaction that changed
// the order or ticket. Runs from the copy beside the compiled rules, hence the ./quality path.
const { passengerDefaults, stats, serviceScore } = require('./quality')

/**
 * @param {*} repo
 * @param {string} driverId
 * @param {(s: ReturnType<typeof stats>) => void} change
 * @param {number} now
 * @param {Record<string, unknown>} [extra] more driver columns to save with the counters
 */
async function bumpDriver(repo, driverId, change, now, extra = {}) {
  if (!driverId) return
  const d = await repo.read('drivers', driverId)
  if (!d) return
  const s = stats(d.stats)
  change(s)
  await repo.update('drivers', driverId, { stats: s, score: serviceScore(s, now), ...extra })
}
/**
 * @param {*} repo
 * @param {string} uid
 * @param {(s: typeof passengerDefaults) => void} change
 * @param {(s: typeof passengerDefaults) => Record<string, unknown>} [extra] more user columns, from the new counters
 */
async function bumpPassenger(repo, uid, change, extra = () => ({})) {
  if (!uid) return
  const u = await repo.read('users', uid)
  if (!u) return
  const s = { ...passengerDefaults, ...(u.stats || {}) }
  change(s)
  await repo.update('users', uid, { stats: s, ...extra(s) })
}
module.exports = { bumpDriver, bumpPassenger }
