// @ts-check
// 司机管理 and 司机审核: applications, profile changes, papers, suspension and bans.
const { randomUUID } = require('node:crypto')
const { ownedUploads } = require('../shared/postgres/index.cjs')
const { requireValue, value, driverInput } = require('../core/policy')
const { inScope } = require('../core/operations')
const { reviewed } = require('../platform/notices')
const { requireNotBlacklisted, addBlacklist } = require('../platform/blacklist')
const { passengerInScope } = require('./passengers')

// A driver who can no longer take calls must not keep holding a 指派 offer: the passenger would
// wait it out and the driver would be charged a miss. The order timer offers it to the next driver.
async function releaseOffers(tx, driverId) {
  const held = await tx.find('orders', { status: 'pending', assignedTo: driverId }, { limit: 5 })
  for (const row of held)
    await tx.update('orders', row._id, { assignedTo: '', assignedUntil: null, assignCheckedAt: 0 })
}
async function saveDriver(tx, { id, data, revision }, _admin, role) {
  const fields = driverInput(data)
  const record = await tx.read('drivers', id)
  requireValue(
    record && ['active', 'disabled'].includes(record.status) && !record.activeOrderId,
    '司机不存在或正在接单中',
  )
  inScope(role, record.areaId)
  checkRevision(record, revision)
  if (fields.plate !== record.plate) await requireNotBlacklisted(tx, { plate: fields.plate })
  if (await tx.read('driverPresence', id)) await tx.update('driverPresence', id, { plate: fields.plate })
  await tx.update('drivers', id, { ...fields, reviewRevision: randomUUID() })
  return '更新车辆及司机资料'
}
function checkRevision(record, revision) {
  requireValue(!!revision && revision === record.reviewRevision, '资料已更新，请刷新并重新核对')
}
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
// Apply or refuse the plate, model, seats and papers a driver submitted from the Mini Program.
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
    if (c.plate) await requireNotBlacklisted(tx, { plate: fields.plate })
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
  // The reviewer may set the service area while approving, or clear it with an empty value. A
  // limited role only to its own areas, so never to 不限区域. Without the field it stays as requested.
  const chosen = input.approve && input.areaId !== undefined
  const areaId = chosen ? value(input.areaId, 100, true) : ''
  if (chosen && !areaId) inScope(role, '')
  if (areaId) {
    inScope(role, areaId)
    await tx.advisory('area:' + areaId)
    requireValue(await tx.read('areas', areaId), '区域不存在')
  }
  if (input.approve) {
    await verifyPapers(tx, record, record.photos)
    await requireNotBlacklisted(tx, record)
    const user = await tx.read('users', record.boundOpenid)
    requireValue(
      user &&
        user.status === 'active' &&
        user.applicationId === id &&
        user.phone === record.phone &&
        !user.driverId,
      '申请人账号状态已变化，无法通过',
    )
    await tx.update('drivers', id, { status: 'active', reviewedAt, ...(chosen ? { areaId } : {}) })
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
  // A banned driver can still be moved, or their area could never be removed.
  requireValue(record && ['active', 'disabled', 'banned'].includes(record.status), '司机不存在')
  requireValue(record.status !== 'banned' || !dispatchEnabled, '司机已封禁，不能开启接单')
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
  if (record.phone) await addBlacklist(tx, 'phone', record.phone, reason, admin._id)
  if (record.plate) await addBlacklist(tx, 'plate', record.plate, reason, admin._id)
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
module.exports = { saveDriver, reviewDriver, reviewChange, changeStatus, driverRules, banDriver, faceCheck }
