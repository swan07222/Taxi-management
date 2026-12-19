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
  const [online, calls, completed, expired] = await Promise.all([
    count(db, 'drivers', { online: true, status: 'active', lastSeenAt: c.gte(now - 60000) }),
    ...['createdAt', 'completedAt', 'expiredAt'].map((field) =>
      count(db, 'orders', { [field]: c.gte(midnight) }),
    ),
  ])
  return { online, calls, completed, expired }
}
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
  const query =
    table === 'orders' ? filters(filter, db.command) : table === 'users' ? { role: 'passenger' } : {}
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
    const { _id, createdAt, phone, name, plate, vehicleModel, status, content, handled } = row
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
async function mutate(db, adminId, { action, id, data = {}, enabled }) {
  if (action !== 'saveSettings' && !(action === 'saveDriver' && !id)) value(id, 128)
  return db.runTransaction(async (tx) => {
    let target = id,
      detail = ''
    if (action === 'saveDriver') {
      const fields = driverInput(data)
      if (!id) {
        const added = await tx
          .collection('drivers')
          .add({
            data: {
              ...fields,
              createdAt: Date.now(),
              online: false,
              lastSeenAt: 0,
              status: 'active',
              boundOpenid: '',
              activeOrderId: '',
            },
          })
        target = added._id
        detail = '新增司机'
      } else {
        const record = await read(tx, 'drivers', id)
        requireValue(record && !record.activeOrderId, '司机正在接单中')
        const changed = record.phone !== fields.phone
        if (changed && record.boundOpenid) {
          const user = await read(tx, 'users', record.boundOpenid)
          if (user?.driverId === id)
            await tx
              .collection('users')
              .doc(user._id)
              .update({ data: { driverId: '', role: 'passenger' } })
        }
        await tx
          .collection('drivers')
          .doc(id)
          .update({
            data: { ...fields, ...(changed ? { boundOpenid: '', online: false, lastSeenAt: 0 } : {}) },
          })
        detail = '更新车辆及司机资料'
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
    case 'driverStatus':
    case 'passengerStatus':
    case 'handleFeedback':
      return mutate(db, adminId, input)
    default:
      return list(db, adminId, input, Date.now())
  }
}
module.exports = { handleAdmin }
