// @ts-check
// 乘客管理. Passengers belong to no area, so a limited role reaches only those who rode in its own.
const { requireValue } = require('../core/policy')
const { inScope, scoped, limited } = require('../core/operations')

async function passengerInScope(tx, role, uid) {
  if (!role || !limited(role)) return
  const rides = await tx.find('orders', scoped(tx, role, { passengerOpenid: uid }), {
    fields: ['_id'],
    limit: 1,
  })
  inScope(role, rides.length ? role.scope[0] : '')
}
async function flagPassenger(tx, { id, flagged }, _admin, role) {
  requireValue(typeof flagged === 'boolean')
  const record = await tx.read('users', id)
  requireValue(record && record.role === 'passenger', '乘客不存在')
  await passengerInScope(tx, role, id)
  await tx.update('users', id, { flagged })
  return flagged ? '标记关注' : '取消标记'
}
module.exports = { passengerInScope, flagPassenger }
