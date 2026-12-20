const { leaseMs } = require('./contracts')
const { overdue, overdueQuery } = require('./recovery')
const { requireValue, value, mask, orderView, filters } = require('./policy')
const { redact } = require('./operations')
const { log } = require('./audit')

// Fetch only the columns needed for projection, redaction and the next cursor.
const fields = {
  users: ['_id', 'createdAt', 'phone', 'status'],
  drivers: ['_id', 'createdAt', 'phone', 'name', 'plate', 'vehicleModel', 'status', 'reason', 'online'],
  orders: [
    '_id',
    'createdAt',
    'driverId',
    'status',
    'pickupAddress',
    'destinationAddress',
    'passengerPhone',
    'acceptedAt',
    'arrivedAt',
  ],
  feedback: ['_id', 'createdAt', 'content', 'handled'],
  adminLogs: ['_id', 'createdAt', 'adminId', 'action', 'target', 'detail'],
}
/**
 * @param {*} db
 * @param {string} adminId
 * @param {{ action: string, filter?: { date?: string, status?: string, driverId?: string, phone?: string }, offset?: number, before?: { id: string, createdAt: number } }} input
 * @param {number} now
 */
async function list(db, adminId, { action, filter = {}, offset = 0, before }, now) {
  requireValue(filter && typeof filter === 'object' && !Array.isArray(filter))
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
  if (table === 'orders') {
    if (filter.status === 'overdue') {
      const rest = filters({ ...filter, status: '' }, db.command)
      const due = overdueQuery(db.command, now)
      query = Object.keys(rest).length ? db.command.and([rest, due]) : due
    } else query = filters(filter, db.command)
  } else if (table === 'users') query = { role: 'passenger' }
  else if (table === 'drivers' && filter.status) {
    requireValue(['pending', 'active', 'disabled', 'rejected'].includes(filter.status))
    query = { status: filter.status }
  }
  if (before !== undefined) {
    requireValue(offset === 0 && Number.isSafeInteger(before?.createdAt))
    const id = value(before.id, 100)
    const c = db.command
    const boundary = c.or([
      { createdAt: c.lt(before.createdAt) },
      { createdAt: before.createdAt, _id: c.lt(id) },
    ])
    query = typeof query === 'function' || Object.keys(query).length ? c.and([query, boundary]) : boundary
  }
  if (action === 'exportOrders' && offset === 0 && !before) await log(db, adminId, action, table, '筛选导出')
  const data = await db.find(table, query, {
    fields: fields[table],
    sort: [
      ['createdAt', 'desc'],
      ['_id', 'desc'],
    ],
    limit,
    offset,
  })
  const onlineIds = new Set()
  if (table === 'drivers' && data.length) {
    const live = await db.find(
      'driverPresence',
      { _id: db.command.in(data.map((row) => row._id)), lastSeenAt: db.command.gte(now - leaseMs) },
      { fields: ['_id'], limit },
    )
    for (const row of live) onlineIds.add(row._id)
  }
  const items = data.map((row) => {
    const { _id, createdAt, phone, name, plate, vehicleModel, status, content, handled, reason } = row
    switch (table) {
      case 'users':
        return { _id, phone: mask(phone), status, createdAt }
      case 'drivers':
        return {
          _id,
          createdAt,
          phone: status === 'deleted' ? '' : mask(phone),
          name,
          plate,
          vehicleModel,
          status,
          reason: redact(reason) || '',
          online: status === 'active' && !!row.online && onlineIds.has(_id),
        }
      case 'orders':
        return { ...orderView(row), overdue: overdue(row, now) }
      case 'feedback':
        return { _id, content: redact(content), createdAt, handled }
      default:
        return { ...row, detail: redact(row.detail) }
    }
  })
  return { items, more: data.length === limit }
}

module.exports = { list }
