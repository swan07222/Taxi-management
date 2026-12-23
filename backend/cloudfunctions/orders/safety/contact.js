// @ts-check
// Calls between the passenger and the driver, through a masked number when a provider is configured.
const { randomBytes } = require('node:crypto')
const { active } = require('../shared/dispatch')
const { contactWindow } = require('../shared/quality')
const { check } = require('../core/errors')
const { transact } = require('../core/repository')
const { member } = require('../account/account')
const privacy = require('./privacy')

// Who may reach whom on this order: the passenger and the assigned driver while it is open, and
// the passenger for a day after a completed trip.
async function parties(repo, uid, id, now = Date.now()) {
  const order = await repo.read('orders', id)
  const passenger = order?.passengerOpenid === uid
  const recent =
    passenger && order.status === 'completed' && order.completedAt + contactWindow > now && !!order.driverId
  check(order && (active(order) || recent) && order.driverId, '订单已结束', 'STATE_CHANGED')
  const driver = await repo.read('drivers', order.driverId)
  check(passenger || driver?.boundOpenid === uid, '无权执行该操作')
  // A deleted account keeps a placeholder instead of a phone number.
  check(driver && driver.status !== 'deleted', '司机已注销，请联系客服', 'STATE_CHANGED')
  return { order, driver, passenger }
}
// Bind outside the transaction. A unique claim belongs to just one assignment.
const claimMs = 10000
const claimOf = (order) => Number(/^claim:(\d+):/.exec(order.privacyBinding || '')?.[1] || 0)
async function contact(db, uid, input) {
  await member(db, uid)
  const masked = privacy.configured()
  let claim = ''
  let expires = 0
  const first = await transact(db, async (repo, now) => {
    claim = ''
    const found = await parties(repo, uid, input.id, now)
    if (masked && !privacy.current(found.order, now) && now - claimOf(found.order) > claimMs) {
      claim = 'claim:' + now + ':' + randomBytes(12).toString('hex')
      expires = now + privacy.ttlMinutes * 60000
      await repo.update('orders', found.order._id, {
        privacyBinding: claim,
        privacyNumber: null,
        privacyUntil: null,
      })
    }
    return found
  })
  let binding = null
  if (claim)
    binding = await privacy.bind(
      first.order._id + ':' + (first.order.redispatches || 0) + ':' + claim.split(':')[2],
      first.order.passengerPhone,
      first.driver.phone,
      privacy.ttlMinutes,
    )
  else if (masked && !privacy.current(first.order)) await settled(db, input.id)
  let installed = false
  let outcome
  try {
    outcome = await transact(db, async (repo, now) => {
      installed = false
      const { order, driver, passenger } = await parties(repo, uid, input.id, now)
      check(
        order.driverId === first.order.driverId &&
          order.acceptedAt === first.order.acceptedAt &&
          order.redispatches === first.order.redispatches,
        '司机已变化，请刷新',
        'STATE_CHANGED',
      )
      // Record the attempt even when no number can be given: it is evidence for cancellation fault.
      const patch = {
        contacts: [
          ...(Array.isArray(order.contacts) ? order.contacts : []),
          { by: passenger ? 'passenger' : 'driver', at: now },
        ].slice(-50),
      }
      let number = privacy.current(order, now)
      const mine = claim && !number && order.privacyBinding === claim
      if (mine && binding && expires > now) {
        installed = true
        number = binding.number
        Object.assign(patch, {
          privacyNumber: binding.number,
          privacyBinding: binding.bindingId,
          privacyUntil: expires,
        })
      } else if (mine) patch.privacyBinding = null
      await repo.update('orders', order._id, patch)
      if (!number && masked) return null
      return { phone: number || (passenger ? driver.phone : order.passengerPhone), masked: !!number }
    })
  } catch (error) {
    installed = false
    throw error
  } finally {
    if (binding && !installed) {
      const latest = await db.read('orders', input.id)
      if (latest?.privacyBinding !== binding.bindingId)
        await db.add('retiredBindings', binding.bindingId, { expiresAt: expires })
    }
  }
  // With masked numbers configured, never fall back to a real number.
  check(outcome, '暂时无法接通，请稍后重试', 'CONTACT_UNAVAILABLE')
  return outcome
}
// Wait briefly for another caller's binding on the same order.
async function settled(db, id) {
  for (let i = 0; i < 20; i++) {
    const order = await db.read('orders', id)
    if (!order || privacy.current(order) || !claimOf(order)) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}
module.exports = { contact }
