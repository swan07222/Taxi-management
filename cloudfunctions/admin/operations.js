const { mask } = require('./policy')
const base = ['dashboard']
const tickets = ['feedback', 'handleFeedback', 'orders', 'orderDetail', 'resolvePickup']
const fleet = [
  'drivers',
  'driverStatus',
  'reviewDriver',
  'saveDriver',
  'pendingCount',
  'dispatch',
  'exportOrders',
]
const roles = {
  viewer: base,
  support: [...base, ...tickets, 'passengers'],
  operations: [...base, ...tickets, ...fleet],
  owner: [...base, ...tickets, ...fleet, 'settings', 'saveSettings', 'logs', 'passengers', 'passengerStatus'],
}
function permissions(admin) {
  return Object.hasOwn(roles, admin.staffRole) ? roles[admin.staffRole] : []
}
function authorize(admin, action) {
  if (!permissions(admin).includes(action))
    throw Object.assign(Error('当前账号无权执行此操作'), { safe: true, status: 403 })
}
const redact = (s) => s?.replace(/1\d{10}/g, mask)
module.exports = { authorize, permissions, redact }
