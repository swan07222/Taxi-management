// @ts-check
// Counters changed by staff decisions. A passenger with enough upheld complaints is flagged here;
// the orders service only counts.
const { complaintFlag } = require('../shared/quality')
const counters = require('../shared/counters.cjs')

const bumpPassenger = (tx, uid, change) =>
  counters.bumpPassenger(tx, uid, change, (s) => (s.complaints >= complaintFlag ? { flagged: true } : {}))
module.exports = { bumpDriver: counters.bumpDriver, bumpPassenger }
