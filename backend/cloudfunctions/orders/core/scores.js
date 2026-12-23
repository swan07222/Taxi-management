// @ts-check
// Counters and staff alerts. Call inside the transaction that changed the order.
const { bumpDriver, bumpPassenger } = require('../shared/counters.cjs')

// The service area staff filter by: the order's, else the driver's. Without either the column stays
// empty for the PostgreSQL trigger (migration 012) to fill, if it can.
async function areaOf(repo, areaId, driverId) {
  if (areaId) return areaId
  if (!driverId) return ''
  return (await repo.read('drivers', driverId))?.areaId || ''
}
/** @param {*} repo @param {Record<string, any>} alert */
async function raise(repo, alert) {
  const { areaId, ...rest } = alert
  const area = await areaOf(repo, areaId, rest.driverId)
  await repo.insert('alerts', { handled: false, ...rest, ...(area ? { areaId: area } : {}) })
}
module.exports = { bumpDriver, bumpPassenger, raise, areaOf }
