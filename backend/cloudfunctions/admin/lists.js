const { leaseMs } = require('./contracts')
const { overdue, overdueQuery } = require('./recovery')
const { requireValue, value, mask, orderView, filters } = require('./policy')
const { redact } = require('./operations')
const { log } = require('./audit')
const { expiryNote } = require('./documents')

// Fetch only the columns needed for projection, redaction and the next cursor.
const fields = {
  users: ['_id', 'createdAt', 'phone', 'status', 'stats', 'flagged', 'nickname'],
  drivers: [
    '_id',
    'createdAt',
    'phone',
    'name',
    'plate',
    'vehicleModel',
    'status',
    'reason',
    'online',
    'seats',
    'expiry',
    'changedAt',
    'score',
    'stats',
    'dispatchEnabled',
    'areaId',
  ],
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
    'boardedAt',
    'areaId',
    'fare',
    'fault',
    'estimateMeters',
  ],
  feedback: ['_id', 'createdAt', 'content', 'handled'],
  adminLogs: ['_id', 'createdAt', 'adminId', 'action', 'target', 'detail'],
}
/**
 * @param {*} db
 * @param {string} adminId
 * @param {{ action: string, filter?: Record<string, string>, offset?: number, before?: { id: string, createdAt: number } }} input
 * @param {number} now
 * @param {string[]} scope area ids the role is limited to; empty means every area
 */
async function list(db, adminId, { action, filter = {}, offset = 0, before }, now, scope = []) {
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
  // Papers expiring soon are found among active drivers, so that view reads a larger page.
  const expiring = table === 'drivers' && filter.status === 'expiring'
  const limit = action === 'exportOrders' ? 100 : expiring ? 200 : 20
  /** @type {Record<string, any>} */
  let query = {}
  if (table === 'orders') {
    if (filter.status === 'overdue') {
      const rest = filters({ ...filter, status: '' }, db.command)
      const due = overdueQuery(db.command, now)
      query = Object.keys(rest).length ? db.command.and([rest, due]) : due
    } else query = filters(filter, db.command)
  } else if (table === 'users') {
    query = { role: 'passenger' }
    if (filter.flagged === 'yes') query.flagged = true
    if (filter.phone) {
      requireValue(typeof filter.phone === 'string' && /^1\d{10}$/.test(filter.phone))
      query.phone = filter.phone
    }
  } else if (table === 'drivers' && filter.status === 'changes') query = { changedAt: db.command.gt(0) }
  else if (table === 'drivers' && filter.status === 'expiring') query = { status: 'active' }
  else if (table === 'drivers' && filter.status) {
    requireValue(['pending', 'active', 'disabled', 'rejected', 'banned'].includes(filter.status))
    query = { status: filter.status }
  }
  if (table === 'drivers' && filter.areaId) query = { ...query, areaId: value(filter.areaId, 100) }
  // A role limited to some areas sees only their orders and drivers.
  if (scope.length && (table === 'orders' || table === 'drivers')) {
    const c = db.command
    const limited = { areaId: c.in(scope) }
    query = typeof query === 'function' || Object.keys(query).length ? c.and([query, limited]) : limited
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
  // The orders table shows who drove, not an internal id.
  const drivers = new Map()
  if (table === 'orders' && action !== 'exportOrders') {
    const ids = [...new Set(data.map((row) => row.driverId).filter(Boolean))]
    if (ids.length) {
      const found = await db.find(
        'drivers',
        { _id: db.command.in(ids) },
        { fields: ['_id', 'name', 'plate'], limit: ids.length },
      )
      for (const d of found) drivers.set(d._id, [d.name, d.plate].filter(Boolean).join(' · '))
    }
  }
  const rows = expiring ? data.filter((row) => expiryNote(row.expiry, now)) : data
  const items = rows.map((row) => {
    const { _id, createdAt, phone, name, plate, vehicleModel, status, content, handled, reason } = row
    switch (table) {
      case 'users': {
        const st = row.stats || {}
        return {
          _id,
          phone: mask(phone),
          nickname: row.nickname || '',
          status,
          createdAt,
          orders: st.orders || 0,
          completion: st.orders ? Math.round(((st.completed || 0) * 100) / st.orders) + '%' : '—',
          complaints: st.complaints || 0,
          flagged: !!row.flagged,
        }
      }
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
          seats: row.seats || '',
          papers: expiryNote(row.expiry, now),
          changed: !!row.changedAt,
          score: row.score ?? 100,
          dispatchEnabled: row.dispatchEnabled !== false,
          areaId: row.areaId || '',
        }
      case 'orders':
        return action === 'exportOrders'
          ? {
              ...orderView(row),
              acceptedAt: row.acceptedAt || '',
              boardedAt: row.boardedAt || '',
              meters: row.fare?.meters ?? row.estimateMeters ?? '',
            }
          : { ...orderView(row), driver: drivers.get(row.driverId) || '', overdue: overdue(row, now) }
      case 'feedback':
        return { _id, content: redact(content), createdAt, handled }
      default:
        return { ...row, detail: redact(row.detail) }
    }
  })
  return { items, more: !expiring && data.length === limit }
}

module.exports = { list }
