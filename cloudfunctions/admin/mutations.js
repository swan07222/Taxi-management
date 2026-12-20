const { authorize } = require('./operations')
const { log } = require('./audit')
const { requireSession, requireValue, value, driverInput, settingsInput } = require('./policy')
const { resolvePickup } = require('./recovery')

async function saveDriver(tx, { id, data }) {
  const fields = driverInput(data)
  const record = await tx.read('drivers', id)
  requireValue(
    record && ['active', 'disabled'].includes(record.status) && !record.activeOrderId,
    '司机不存在或正在接单中',
  )
  if (await tx.read('driverPresence', id)) await tx.update('driverPresence', id, { plate: fields.plate })
  await tx.update('drivers', id, fields)
  return '更新车辆及司机资料'
}

async function reviewDriver(tx, input) {
  const { id } = input
  requireValue(typeof input.approve === 'boolean')
  const record = await tx.read('drivers', id)
  requireValue(record && record.status === 'pending', '申请不存在或已处理')
  const reviewedAt = Date.now()
  if (input.approve) {
    const user = await tx.read('users', record.boundOpenid)
    requireValue(
      user &&
        user.status === 'active' &&
        user.applicationId === id &&
        user.phone === record.phone &&
        !user.driverId,
      '申请人账号状态已变化，无法通过',
    )
    await tx.update('drivers', id, { status: 'active', reviewedAt })
    await tx.update('users', user._id, { role: 'driver', driverId: id })
    return '通过司机申请'
  }
  const reason = value(input.reason, 60)
  await tx.update('drivers', id, { status: 'rejected', reason, reviewedAt })
  return '驳回：' + reason
}

async function changeStatus(tx, { id, action, enabled, reason: note }) {
  requireValue(typeof enabled === 'boolean')
  const driver = action === 'driverStatus'
  const table = driver ? 'drivers' : 'users'
  const record = await tx.read(table, id)
  requireValue(
    record &&
      record.status !== 'deleting' &&
      (driver || record.role === 'passenger') &&
      !record.activeOrderId,
    '账号类型不符或已有进行中的订单',
  )
  if (driver) requireValue(['active', 'disabled'].includes(record.status), '请先审核该申请')
  if (driver && (await tx.read('driverPresence', id))) await tx.remove('driverPresence', id)
  const status = enabled ? 'active' : driver ? 'disabled' : 'blocked'
  const reason = enabled ? '' : value(note, 100)
  await tx.update(table, id, driver ? { status, online: false, reason } : { status })
  return enabled ? '启用' : '停用 ' + reason
}

async function handleFeedback(tx, { id }) {
  requireValue(await tx.read('feedback', id), '反馈不存在')
  await tx.update('feedback', id, { handled: true })
  return ''
}

async function saveSettings(tx, { data }) {
  const next = settingsInput(data)
  await tx.set('settings', 'default', next)
  return next.serviceCity + ' / ' + next.radiusMeters + '米 / ' + next.orderTimeoutSeconds + '秒'
}

const handlers = {
  resolvePickup: (tx, input, admin) => resolvePickup(tx, admin, input, Date.now()),
  saveDriver,
  reviewDriver,
  driverStatus: changeStatus,
  passengerStatus: changeStatus,
  handleFeedback,
  saveSettings,
}
const isMutation = (action) => Object.hasOwn(handlers, action)

// Role and revision checks, changes and the audit insert must commit together.
async function mutate(db, session, input) {
  const { action, id } = input
  if (action !== 'saveSettings') value(id, 128)
  return db.runTransaction(async (tx) => {
    const admin = await tx.read('admins', session.id)
    requireSession(admin, session)
    authorize(admin, action)
    const detail = await handlers[action](tx, input, admin)
    await log(tx, session.id, action, action === 'saveSettings' ? 'default' : id, detail)
    return { ok: true }
  })
}

module.exports = { mutate, isMutation }
