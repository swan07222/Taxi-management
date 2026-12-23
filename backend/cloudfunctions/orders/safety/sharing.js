// @ts-check
// The trip link a passenger sends to family.
const { randomBytes } = require('node:crypto')
const { active } = require('../shared/dispatch')
const { leaseMs } = require('../shared/contracts')
const { place } = require('../shared/records.cjs')
const { check } = require('../core/errors')
const { transact } = require('../core/repository')
const { member } = require('../account/account')

const shareMs = 12 * 3600000
async function share(db, uid, input) {
  return transact(db, async (repo, now) => {
    await member(repo, uid)
    const order = await repo.read('orders', input.id)
    check(order?.passengerOpenid === uid, '订单不存在', 'INVALID')
    check(['accepted', 'arrived', 'riding'].includes(order.status), '司机接单后才能分享行程', 'STATE_CHANGED')
    if (order.shareToken && order.shareUntil > now) return { token: order.shareToken }
    const token = randomBytes(18).toString('base64url')
    await repo.update('orders', order._id, { shareToken: token, shareUntil: now + shareMs })
    return { token }
  })
}
// What a contact the passenger shared with may see: no phone numbers, no route history.
// The share token is the permission: family members open the link without binding a phone, so no
// user record is needed. A WeChat identity still is, and an account staff have closed stays closed.
async function shared(db, uid, input) {
  check(typeof uid === 'string' && uid.length > 0, '账号不可用，请联系客服', 'UNAUTHENTICATED')
  const viewer = await db.read('users', uid)
  check(!viewer || viewer.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  return db.runTransaction(
    async (tx) => {
      const now = Date.now()
      const [order] = await tx.find('orders', { shareToken: input.token }, { limit: 1 })
      check(order && order.shareUntil > now, '分享已失效', 'STATE_CHANGED')
      const driver = order.driverId ? await tx.read('drivers', order.driverId) : null
      const live = order.driverId && active(order) ? await tx.read('driverPresence', order.driverId) : null
      return {
        status: order.status,
        pickup: order.pickupAddress,
        destination: order.destinationAddress || '',
        plate: driver?.plate || '',
        model: driver?.vehicleModel || '',
        driver: driver ? driver.name.slice(0, 1) + '师傅' : '',
        location:
          live?.activeOrderId === order._id && live?.location && live.lastSeenAt >= now - leaseMs
            ? place(live.location, '车辆位置')
            : null,
        updatedAt:
          (live?.activeOrderId === order._id && live?.lastSeenAt) ||
          order.completedAt ||
          order.cancelledAt ||
          order.createdAt,
      }
    },
    { readOnly: true },
  )
}
module.exports = { share, shared }
