// @ts-check
// Emergency reports from either party (紧急求助).
const { createHash } = require('node:crypto')
const { active, validPlace } = require('../shared/dispatch')
const { check } = require('../core/errors')
const { transact } = require('../core/repository')
const { raise } = require('../core/scores')
const { member } = require('../account/account')

// Request: { action: 'sos', id?: orderId, incidentId?, location?: Place }. Either party of the order may raise
// it: the passenger of their own order, or the driver assigned to an open order. Without a usable
// order the alert still records who raised it and where.
const sosPerWindow = 5,
  sosWindowMs = 10 * 60000
async function sos(db, uid, input) {
  const id = typeof input.orderId === 'string' && !input.id ? input.orderId : input.id
  check(
    id === undefined || (typeof id === 'string' && id.length > 0 && id.length <= 100),
    '参数不正确',
    'INVALID',
  )
  return transact(db, async (repo, now) => {
    // member locks the caller until commit, serializing first delivery and all retries.
    // The key stays private and survives erasure to suppress late replays.
    const user = await member(repo, uid)
    const where = validPlace(input.location) ? repo.point(input.location) : null
    // Older clients send no incident ID: their alerts are not merged, but still count to the cap.
    const sosKey = input.incidentId
      ? createHash('sha256')
          .update(JSON.stringify([uid, input.incidentId]))
          .digest('hex')
      : null
    const [existing] = sosKey ? await repo.find('alerts', { sosKey }, { fields: ['_id'], limit: 1 }) : []
    if (existing) {
      // Lock against a concurrent claim, resolution or account cleanup.
      const row = await repo.read('alerts', existing._id)
      if (input.freshFix && where && !row.handled && !row.locationErased && row.locationVersion < 2) {
        await repo.update('alerts', row._id, { location: where, locationVersion: 2 })
      }
      return { received: true, reporter: row.reporter }
    }
    const driver = user.driverId ? await repo.read('drivers', user.driverId) : null
    const driverId = driver?.boundOpenid === uid ? driver._id : ''
    let order = id ? await repo.read('orders', id) : null
    let reporter = ''
    if (order?.passengerOpenid === uid) reporter = 'passenger'
    else if (order && driverId && order.driverId === driverId && active(order)) reporter = 'driver'
    else order = null
    if (!reporter) reporter = driverId && user.role === 'driver' ? 'driver' : 'passenger'
    // Retries of one incident are merged above. Separate incidents are capped, so a looping or
    // hostile client cannot flood the staff queue; the page still offers the 110 call.
    const recent = await repo.find(
      'alerts',
      {
        kind: 'sos',
        reporter,
        ...(reporter === 'driver' ? { driverId } : { passengerOpenid: uid }),
        createdAt: repo.command.gt(now - sosWindowMs),
      },
      { fields: ['_id'], limit: sosPerWindow },
    )
    check(recent.length < sosPerWindow, '求助已多次发送，紧急情况请直接拨打 110', 'RATE_LIMITED')
    await raise(repo, {
      sosKey,
      location: where,
      locationVersion: where ? (input.freshFix ? 2 : 1) : 0,
      kind: 'sos',
      reporter,
      orderId: order?._id || '',
      driverId: order?.driverId || (reporter === 'driver' ? driverId : ''),
      passengerOpenid: order?.passengerOpenid || (reporter === 'passenger' ? uid : ''),
      // Without an order area, raise() uses the driver's.
      areaId: order?.areaId || '',
      detail: (reporter === 'driver' ? '司机' : '乘客') + '发起紧急求助',
      createdAt: now,
    })
    return { received: true, reporter }
  })
}
module.exports = { sos }
