// Every staff write: its handler, the checks they share and the audit entry, in one transaction.
const { requireSession, requireValue, value, settingsInput } = require('./core/policy')
const { authorize, platformWide, requireUnlimited } = require('./core/operations')
const { log } = require('./core/audit')
const { resolvePickup } = require('./trips/recovery')
const orderops = require('./trips/orderops')
const risk = require('./trips/risk')
const tickets = require('./trips/tickets')
const drivers = require('./people/drivers')
const passengers = require('./people/passengers')
const staff = require('./people/staff')
const rules = require('./platform/rules')
const content = require('./platform/content')
const system = require('./platform/system')
const blacklist = require('./platform/blacklist')

async function handleFeedback(tx, { id }) {
  requireValue(await tx.read('feedback', id), '反馈不存在')
  await tx.update('feedback', id, { handled: true })
  return ''
}

async function saveSettings(tx, { data }) {
  const next = settingsInput(data)
  // Write only these columns, so a concurrent save from 派单与计价 is not overwritten.
  if (await tx.read('settings', 'default')) await tx.update('settings', 'default', next)
  else await tx.set('settings', 'default', next)
  return next.serviceCity + ' / ' + next.radiusMeters + '米 / ' + next.orderTimeoutSeconds + '秒'
}

// Ends the caller's current sessions, including the one sending this request.
async function logout(tx, _input, admin) {
  await tx.update('admins', admin._id, { sessionVersion: (admin.sessionVersion ?? 0) + 1 })
  return '退出登录'
}

const handlers = {
  resolvePickup: (tx, input, admin, role) => resolvePickup(tx, admin, input, Date.now(), role),
  saveDriver: drivers.saveDriver,
  reviewDriver: drivers.reviewDriver,
  reviewChange: drivers.reviewChange,
  driverStatus: drivers.changeStatus,
  passengerStatus: drivers.changeStatus,
  handleFeedback,
  saveSettings,
  driverRules: drivers.driverRules,
  banDriver: drivers.banDriver,
  faceCheck: drivers.faceCheck,
  flagPassenger: passengers.flagPassenger,
  judgeFault: risk.judgeFault,
  closeTrip: risk.closeTrip,
  assignOrder: orderops.assignOrder,
  extendOrder: orderops.extendOrder,
  requeueOrder: orderops.requeueOrder,
  handleAlert: risk.handleAlert,
  saveTicket: tickets.saveTicket,
  assignTicket: tickets.assignTicket,
  resolveTicket: tickets.resolveTicket,
  closeTicket: tickets.closeTicket,
  saveRules: rules.saveRules,
  saveArea: rules.saveArea,
  removeArea: rules.removeArea,
  saveSpot: rules.saveSpot,
  removeSpot: rules.removeSpot,
  saveAnnouncement: content.saveAnnouncement,
  saveFeedPost: content.saveFeedPost,
  saveDictionary: system.saveDictionary,
  saveVersion: system.saveVersion,
  requestJob: system.requestJob,
  saveBlacklist: blacklist.saveBlacklist,
  removeBlacklist: blacklist.removeBlacklist,
  saveStaff: staff.saveStaff,
  resetPassword: staff.resetPassword,
  saveRole: staff.saveRole,
  removeRole: staff.removeRole,
  changePassword: staff.changePassword,
  logout,
}
const isMutation = (action) => Object.hasOwn(handlers, action)
// These act on one existing record named by id.
const needsId = new Set([
  'resolvePickup',
  'saveDriver',
  'reviewDriver',
  'reviewChange',
  'driverStatus',
  'passengerStatus',
  'handleFeedback',
  'driverRules',
  'banDriver',
  'faceCheck',
  'flagPassenger',
  'judgeFault',
  'closeTrip',
  'assignOrder',
  'extendOrder',
  'requeueOrder',
  'handleAlert',
  'assignTicket',
  'resolveTicket',
  'closeTicket',
  'removeArea',
  'removeSpot',
  'resetPassword',
  'removeRole',
  'removeBlacklist',
])
// Hard to undo: the console asks twice and sends confirmed: true.
const confirmed = new Set([
  'banDriver',
  'resetPassword',
  'removeRole',
  'removeArea',
  'removeBlacklist',
  'requestJob',
  'closeTrip',
  'requeueOrder',
])

// Any signed-in account may change its own password or sign out, whatever its role.
const personal = new Set(['changePassword', 'logout'])

// Role and revision checks, changes and the audit insert must commit together.
async function mutate(db, session, input) {
  const { action, id } = input
  if (needsId.has(action)) value(id, 128)
  else if (id !== undefined) requireValue(typeof id === 'string' && id.length <= 128)
  if (confirmed.has(action)) requireValue(input.confirmed === true, '请再次确认此操作')
  /** @type {(() => Promise<void>)[]} */
  const after = []
  const result = await db.runTransaction(async (tx) => {
    after.length = 0
    tx.afterCommit = (fn) => after.push(fn)
    const admin = await tx.read('admins', session.id)
    requireSession(admin, session)
    let role = null
    if (!personal.has(action)) {
      requireValue(admin.mustChangePassword !== true, '请先修改初始密码')
      role = await authorize(tx, admin, action)
      if (platformWide.has(action)) requireUnlimited(role)
    }
    const detail = await handlers[action](tx, input, admin, role)
    const target =
      action === 'saveSettings' || action === 'saveRules' ? 'default' : id || input.username || ''
    await log(tx, session.id, action, target, detail)
    return { ok: true }
  })
  // Messages go out once the change is committed; they never fail the request.
  await Promise.allSettled(after.map((fn) => fn()))
  return result
}
module.exports = { mutate, isMutation }
