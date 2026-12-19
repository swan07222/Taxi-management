const {
  authenticate,
  issue,
  requireValue,
  value,
  driverInput,
  settingsInput,
  mask,
  orderView,
  filters,
} = require('./policy')
const read = async (store, table, id) => (await store.collection(table).doc(id).get()).data
const log = (store, adminId, action, target = '', detail = '') =>
  store.collection('adminLogs').add({ data: { adminId, action, target, detail, createdAt: Date.now() } })
const count = async (db, table, query) => (await db.collection(table).where(query).count()).total
async function dashboard(db, now) {
  const c = db.command,
    midnight = Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
  const [pending, online, calls, completed, expired] = await Promise.all([
    count(db, 'drivers', { status: 'pending' }),
    count(db, 'drivers', { online: true, status: 'active', lastSeenAt: c.gte(now - 60000) }),
    ...['createdAt', 'completedAt', 'expiredAt'].map((field) =>
      count(db, 'orders', { [field]: c.gte(midnight) }),
    ),
  ])
  return { pending, online, calls, completed, expired }
}
/**
 * @param {*} db
 * @param {string} adminId
 * @param {{ action: string, filter?: { date?: string, status?: string, driverId?: string, phone?: string }, offset?: number }} input
 * @param {number} now
 */
async function list(db, adminId, { action, filter = {}, offset = 0 }, now) {
  requireValue(Number.isSafeInteger(offset) && offset >= 0)
  const table = {
    drivers: 'drivers',
    passengers: 'users',
    orders: 'orders',
    exportOrders: 'orders',
    feedback: 'feedback',
    logs: 'adminLogs',
  }[action]
  requireValue(typeof table === 'string')
  const limit = action === 'exportOrders' ? 100 : 20
  let query = {}
  if (table === 'orders') query = filters(filter, db.command)
  else if (table === 'users') query = { role: 'passenger' }
  else if (table === 'drivers' && filter.status) {
    requireValue(['pending', 'active', 'disabled', 'rejected'].includes(filter.status))
    query = { status: filter.status }
  }
  if (action === 'exportOrders' && offset === 0) await log(db, adminId, action, table, '筛选导出')
  const { data } = await db
    .collection(table)
    .where(query)
    .orderBy('createdAt', 'desc')
    .orderBy('_id', 'desc')
    .skip(offset)
    .limit(limit)
    .get()
  const items = data.map((row) => {
    const { _id, createdAt, phone, name, plate, vehicleModel, status, content, handled, reason } = row
    switch (table) {
      case 'users':
        return { _id, phone: mask(phone), status, createdAt }
      case 'drivers':
        return {
          _id,
          phone,
          name,
          plate,
          vehicleModel,
          status,
          reason: reason || '',
          online: status === 'active' && !!row.online && row.lastSeenAt >= now - 60000,
        }
      case 'orders':
        return orderView(row)
      case 'feedback':
        return { _id, content, createdAt, handled }
      default:
        return row
    }
  })
  return { items, more: data.length === limit }
}
// Serialize roster changes with bindings and active order reservations.
async function mutate(db, adminId, input) {
  const { action, id, data = {}, enabled } = input
  if (action !== 'saveSettings') value(id, 128)
  return db.runTransaction(async (tx) => {
    let target = id,
      detail = ''
    if (action === 'saveDriver') {
      const fields = driverInput(data)
      const record = await read(tx, 'drivers', id)
      requireValue(record && !record.activeOrderId, '司机不存在或正在接单中')
      await tx.collection('drivers').doc(id).update({ data: fields })
      detail = '更新车辆及司机资料'
    } else if (action === 'reviewDriver') {
      requireValue(typeof input.approve === 'boolean')
      const record = await read(tx, 'drivers', id)
      requireValue(record && record.status === 'pending', '申请不存在或已处理')
      const reviewedAt = Date.now()
      if (input.approve) {
        const user = await read(tx, 'users', record.boundOpenid)
        requireValue(
          user && user.status === 'active' && user.phone === record.phone && !user.driverId,
          '申请人账号状态已变化，无法通过',
        )
        await tx.collection('drivers').doc(id).update({ data: { status: 'active', reviewedAt } })
        await tx
          .collection('users')
          .doc(user._id)
          .update({ data: { role: 'driver', driverId: id } })
        detail = '通过司机申请'
      } else {
        const reason = value(input.reason, 60)
        await tx
          .collection('drivers')
          .doc(id)
          .update({ data: { status: 'rejected', reason, reviewedAt } })
        detail = '驳回：' + reason
      }
    } else if (action === 'driverStatus' || action === 'passengerStatus') {
      requireValue(typeof enabled === 'boolean')
      const driver = action === 'driverStatus'
      const table = driver ? 'drivers' : 'users'
      const record = await read(tx, table, id)
      requireValue(
        record && (driver || record.role === 'passenger') && !record.activeOrderId,
        '账号类型不符或已有进行中的订单',
      )
      if (driver) requireValue(['active', 'disabled'].includes(record.status), '请先审核该申请')
      const status = enabled ? 'active' : driver ? 'disabled' : 'blocked'
      await tx
        .collection(table)
        .doc(id)
        .update({ data: driver ? { status, online: false, lastSeenAt: 0 } : { status } })
      detail = enabled ? '启用' : '停用'
    } else if (action === 'handleFeedback') {
      requireValue(await read(tx, 'feedback', id), '反馈不存在')
      await tx
        .collection('feedback')
        .doc(id)
        .update({ data: { handled: true } })
    } else if (action === 'saveSettings') {
      target = 'default'
      const next = settingsInput(data)
      await tx.collection('settings').doc(target).set({ data: next })
      detail = next.serviceCity + ' / ' + next.radiusMeters + '米 / ' + next.orderTimeoutSeconds + '秒'
    } else requireValue(false)
    await log(tx, adminId, action, target, detail)
    return { ok: true }
  })
}
async function handleAdmin(db, auth, input) {
  const { action, id } = input
  if (action === 'login') {
    const username = value(input.username, 60)
    const admin = (await db.collection('admins').where({ username }).limit(1).get()).data[0]
    const token = await issue(admin, input.password)
    await log(db, admin._id, 'login')
    return { token }
  }
  const adminId = authenticate(auth)
  requireValue(await read(db, 'admins', adminId), '账号已停用')
  switch (action) {
    case 'dashboard':
      return dashboard(db, Date.now())
    case 'settings': {
      const data = await read(db, 'settings', 'default')
      return data
        ? settingsInput(data)
        : { radiusMeters: 2500, orderTimeoutSeconds: 300, serviceCity: '', announcement: '' }
    }
    case 'orderDetail': {
      const row = await read(db, 'orders', value(id, 100))
      requireValue(row, '订单不存在')
      const driver = row.driverId ? await read(db, 'drivers', row.driverId) : null
      await log(db, adminId, action, id)
      return { ...orderView(row, true), driver: driver ? driver.name + ' · ' + driver.plate : '—' }
    }
    case 'saveSettings':
    case 'saveDriver':
    case 'reviewDriver':
    case 'driverStatus':
    case 'passengerStatus':
    case 'handleFeedback':
      return mutate(db, adminId, input)
    default:
      return list(db, adminId, input, Date.now())
  }
}
module.exports = { handleAdmin }
