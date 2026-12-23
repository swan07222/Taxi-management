// @ts-check
// Order columns both services read and write the same way.

/**
 * A stored point, GeoJSON from older rows or {longitude, latitude}, as a named place. A missing point
 * throws: the expiry sweep relies on that to report a malformed order.
 */
function place(point, name) {
  const [longitude, latitude] = point.coordinates || [point.longitude, point.latitude]
  return { latitude, longitude, name }
}
// A masked number ends with the trip or the driver's claim on it. PostgreSQL triggers queue its
// revocation and keep the recording link.
const noMaskedNumber = Object.freeze({ privacyNumber: null, privacyBinding: null, privacyUntil: null })
/**
 * The driver gives a call back, or staff take it back: the booking waits again from now, and that
 * driver is not offered it another time.
 */
function waitAgain(order, driverId, expiresAt, now) {
  return {
    status: 'pending',
    driverId: '',
    alertsChecked: false,
    ...noMaskedNumber,
    acceptedAt: null,
    arrivedAt: null,
    acceptMeters: null,
    expiresAt,
    assignedTo: '',
    assignedUntil: null,
    assignTried: [driverId],
    redispatches: (order.redispatches || 0) + 1,
    redispatchedAt: now,
    notifyPending: false,
  }
}
/** Rows by id in one query, so a list never reads its related rows one at a time. */
async function byIds(db, table, ids, fields) {
  const wanted = [...new Set(ids.filter(Boolean))]
  if (!wanted.length) return new Map()
  const rows = await db.find(table, { _id: db.command.in(wanted) }, { fields, limit: wanted.length })
  return new Map(rows.map((row) => [row._id, row]))
}
module.exports = { place, noMaskedNumber, waitAgain, byIds }
