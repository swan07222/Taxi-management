const { authorize, inScope, scoped, limited, platformWide, requireUnlimited } = require('./operations')
const { log } = require('./audit')
const { requireSession, requireValue, value, driverInput, settingsInput } = require('./policy')
const { resolvePickup } = require('./recovery')
const staff = require('./staff')
const tickets = require('./tickets')
const risk = require('./risk')
const rules = require('./rules')
const content = require('./content')
const orderops = require('./orderops')
const { reviewed } = require('./notices')

// A driver who can no longer take calls must not keep holding a 指派 offer: the passenger would
// wait it out and the driver would be charged a miss. The order timer offers it to the next driver.
async function releaseOffers(tx, driverId) {
  const held = await tx.find('orders', { status: 'pending', assignedTo: driverId }, { limit: 5 })
  for (const row of held)
    await tx.update('orders', row._id, { assignedTo: '', assignedUntil: null, assignCheckedAt: 0 })
}
async function saveDriver(tx, { id, data }, _admin, role) {
  const fields = driverInput(data)
  const record = await tx.read('drivers', id)
  requireValue(
    record && ['active', 'disabled'].includes(record.status) && !record.activeOrderId,
    '司机不存在或正在接单中',
  )
  inScope(role, record.areaId)
  if (await tx.read('driverPresence', id)) await tx.update('driverPresence', id, { plate: fields.plate })
  await tx.update('drivers', id, fields)
  return '更新车辆及司机资料'
}

const { randomUUID } = require('node:crypto')
function checkRevision(record, revision) {
  requireValue(!!revision && revision === record.reviewRevision, '资料已更新，请刷新并重新核对')
}
// Apply or refuse the plate, model, seats and papers a driver submitted from the Mini Program.
const { ownedUploads } = require('./postgres.cjs')
async function verifyPapers(tx, record, photos) {
  const files = await ownedUploads(tx, record.boundOpenid, photos)
  const ids = Object.values(files)
  requireValue(ids.length === Object.keys(photos || {}).length, '证件来源无法核实，请重新上传')
  if (ids.length) {
    const confirmed = await tx.find(
      'confirmedUploads',
      { _id: tx.command.in(ids) },
      { fields: ['_id'], limit: ids.length },
    )
    requireValue(confirmed.length === ids.length, '证件上传未确认，请重新上传')
  }
}
async function reviewChange(tx, input, _admin, role) {
  const { id } = input
  requireValue(typeof input.approve === 'boolean')
  const record = await tx.read('drivers', id)
  requireValue(
    record && record.changes && ['active', 'disabled'].includes(record.status),
    '变更不存在或已处理',
  )
  inScope(role, record.areaId)
  checkRevision(record, input.revision)
  if (!input.approve) {
    const reason = value(input.reason, 60)
    await tx.update('drivers', id, { changes: null, changedAt: null, changeReason: reason })
    return '驳回资料变更：' + reason
  }
  const c = record.changes
  await verifyPapers(tx, record, c.photos)
  const patch = { reviewRevision: randomUUID(), changes: null, changedAt: null, changeReason: '' }
  if (c.plate || c.vehicleModel) {
    requireValue(!record.activeOrderId, '司机正在接单中，请稍后审核')
    const fields = driverInput({
      name: record.name,
      plate: c.plate || record.plate,
      vehicleModel: c.vehicleModel || record.vehicleModel,
    })
    patch.plate = fields.plate
    patch.vehicleModel = fields.vehicleModel
    if (await tx.read('driverPresence', id)) await tx.update('driverPresence', id, { plate: fields.plate })
  }
  if (c.seats) patch.seats = c.seats
  if (c.photos?.face || c.photos?.idCard) patch.faceCheck = null
  if (c.photos) patch.photos = { ...(record.photos || {}), ...c.photos }
  if (c.expiry) patch.expiry = { ...(record.expiry || {}), ...c.expiry }
  await tx.update('drivers', id, patch)
  return '通过资料变更：' + Object.keys(c).join(',')
}

async function reviewDriver(tx, input, _admin, role) {
  const { id } = input
  requireValue(typeof input.approve === 'boolean')
  const record = await tx.read('drivers', id)
  requireValue(record && record.status === 'pending', '申请不存在或已处理')
  inScope(role, record.areaId)
  checkRevision(record, input.revision)
  const reviewedAt = Date.now()
  // The reviewer may set the service area while approving. A limited role only to its own areas.
  const areaId = input.approve && input.areaId ? value(input.areaId, 100) : ''
  if (areaId) {
    inScope(role, areaId)
    await tx.advisory('area:' + areaId)
    requireValue(await tx.read('areas', areaId), '区域不存在')
  }
  if (input.approve) {
    await verifyPapers(tx, record, record.photos)
    const user = await tx.read('users', record.boundOpenid)
    requireValue(
      user &&
        user.status === 'active' &&
        user.applicationId === id &&
        user.phone === record.phone &&
        !user.driverId,
      '申请人账号状态已变化，无法通过',
    )
    await tx.update('drivers', id, { status: 'active', reviewedAt, ...(areaId ? { areaId } : {}) })
    await tx.update('users', user._id, { role: 'driver', driverId: id })
    tx.afterCommit(() => reviewed(record.boundOpenid, true, ''))
    return '通过司机申请' + (areaId ? ' / 区域 ' + areaId : '')
  }
  const reason = value(input.reason, 60)
  await tx.update('drivers', id, { status: 'rejected', reason, reviewedAt })
  tx.afterCommit(() => reviewed(record.boundOpenid, false, reason))
  return '驳回：' + reason
}

async function changeStatus(tx, { id, action, enabled, reason: note }, _admin, role) {
  requireValue(typeof enabled === 'boolean')
  const driver = action === 'driverStatus'
  const table = driver ? 'drivers' : 'users'
  const record = await tx.read(table, id)
  requireValue(
    record &&
      !['deleting', 'erase_pending'].includes(record.status) &&
      (driver || record.role === 'passenger') &&
      !record.activeOrderId,
    '账号类型不符或已有进行中的订单',
  )
  // Passengers belong to no area: a limited role acts only on passengers who rode in its areas.
  if (driver) inScope(role, record.areaId)
  else await passengerInScope(tx, role, id)
  if (driver)
    requireValue(
      ['active', 'disabled'].includes(record.status) || (enabled && record.status === 'banned'),
      '请先审核该申请',
    )
  if (driver && (await tx.read('driverPresence', id))) await tx.remove('driverPresence', id)
  if (driver && !enabled) await releaseOffers(tx, id)
  const status = enabled ? 'active' : driver ? 'disabled' : 'blocked'
  const reason = enabled ? '' : value(note, 100)
  // Lifting a ban also lifts the dispatch stop the ban set; 停用 never set it.
  const unban = driver && enabled && record.status === 'banned' ? { dispatchEnabled: true } : {}
  await tx.update(table, id, driver ? { status, online: false, paused: false, reason, ...unban } : { status })
  return enabled ? '启用' : '停用 ' + reason
}

// Per-driver dispatch eligibility and service area.
async function driverRules(tx, { id, dispatchEnabled, areaId }, _admin, role) {
  requireValue(typeof dispatchEnabled === 'boolean')
  const record = await tx.read('drivers', id)
  requireValue(record && ['active', 'disabled'].includes(record.status), '司机不存在')
  inScope(role, record.areaId)
  const area = areaId ? value(areaId, 100) : ''
  // A limited role can move a driver only between its own areas, never to 不限区域.
  inScope(role, area)
  if (area) await tx.advisory('area:' + area)
  if (area) requireValue(await tx.read('areas', area), '区域不存在')
  await tx.update('drivers', id, { dispatchEnabled, areaId: area })
  if (!dispatchEnabled) await releaseOffers(tx, id)
  return (dispatchEnabled ? '允许接单' : '暂停派单') + (area ? ' / 区域 ' + area : ' / 不限区域')
}

// 封禁 is stronger than 停用: the account stops at once and its phone and plate are blacklisted,
// so the person cannot apply again with them.
async function banDriver(tx, { id, reason: note }, admin, role) {
  const reason = value(note, 100)
  const record = await tx.read('drivers', id)
  requireValue(record && ['active', 'disabled'].includes(record.status), '司机不存在')
  inScope(role, record.areaId)
  requireValue(!record.activeOrderId, '司机有进行中的订单，请先处理')
  if (await tx.read('driverPresence', id)) await tx.remove('driverPresence', id)
  await releaseOffers(tx, id)
  await tx.update('drivers', id, {
    status: 'banned',
    online: false,
    paused: false,
    reason,
    dispatchEnabled: false,
  })
  if (record.phone) await content.addBlacklist(tx, 'phone', record.phone, reason, admin._id)
  if (record.plate) await content.addBlacklist(tx, 'plate', record.plate, reason, admin._id)
  return '封禁并拉黑：' + reason
}

// The result of comparing the face photo with the ID card, by staff or a verification provider.
async function faceCheck(tx, { id, passed, note, revision }, admin, role) {
  requireValue(typeof passed === 'boolean')
  const record = await tx.read('drivers', id)
  requireValue(record && record.status !== 'deleted', '司机不存在')
  inScope(role, record.areaId)
  checkRevision(record, revision)
  if (passed) await verifyPapers(tx, record, record.photos)
  const result = { passed, note: value(note ?? '', 60, true), by: admin._id, at: Date.now(), source: 'staff' }
  await tx.update('drivers', id, { faceCheck: result })
  return (passed ? '人脸核验通过' : '人脸核验未通过') + (result.note ? '：' + result.note : '')
}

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
  saveDriver,
  reviewDriver,
  reviewChange,
  driverStatus: changeStatus,
  passengerStatus: changeStatus,
  handleFeedback,
  saveSettings,
  driverRules,
  banDriver,
  faceCheck,
  flagPassenger,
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
  saveDictionary: content.saveDictionary,
  saveVersion: content.saveVersion,
  requestJob: content.requestJob,
  saveBlacklist: content.saveBlacklist,
  removeBlacklist: content.removeBlacklist,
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
