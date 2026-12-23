const { olderRows, newest, pageSize } = require('./core/pagination')
const { byIds } = require('./shared/records.cjs')
const { leaseMs } = require('./shared/contracts')
const { overdue, overdueQuery } = require('./trips/recovery')
const { requireValue, value, mask, orderView, orderSummaryFields, filters } = require('./core/policy')
const { redact, scoped } = require('./core/operations')
const { log } = require('./core/audit')
const { expiryNote } = require('./shared/documents')
const { normalizePlate } = require('./shared/vehicle')
const { currentScore } = require('./shared/quality')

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
    'reviewRevision',
    'score',
    'stats',
    'dispatchEnabled',
    'areaId',
  ],
  orders: [...orderSummaryFields, 'acceptedAt', 'arrivedAt', 'boardedAt', 'estimateMeters'],
  feedback: ['_id', 'createdAt', 'content', 'handled'],
  adminLogs: ['_id', 'createdAt', 'adminId', 'action', 'target', 'detail'],
}
// Counting a long order history costs more than reading the page. Orders arrive all the time, so a
// total a few seconds old is as good; turning pages reuses it for longer. One per filter and scope.
const firstPageMs = 10000
const laterPageMs = 60000
const maxTotals = 200
const totals = new WeakMap()
function orderTotal(db, query, key, now, later) {
  if (!totals.has(db)) totals.set(db, new Map())
  const cache = totals.get(db)
  const known = cache.get(key)
  if (known && now - known.at < (later ? laterPageMs : firstPageMs)) return known.promise
  const promise = db.count('orders', query)
  cache.delete(key)
  cache.set(key, { at: now, promise })
  if (cache.size > maxTotals) cache.delete(cache.keys().next().value)
  promise.catch(() => {
    if (cache.get(key)?.promise === promise) cache.delete(key)
  })
  return promise
}
/** @param {unknown} keyword */
function keywordQuery(keyword) {
  const k = value(keyword, 30).replace(/\s+/g, '')
  if (/^1\d{10}$/.test(k)) return { phone: k }
  const plate = normalizePlate(k)
  if (plate && /\d/.test(k)) return { plate }
  return { name: k }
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
    applications: 'drivers',
    passengers: 'users',
    orders: 'orders',
    exportOrders: 'orders',
    feedback: 'feedback',
    logs: 'adminLogs',
  }[action]
  requireValue(typeof table === 'string')
  const exporting = action === 'exportOrders'
  // 司机审核 lists applicants only, whatever the filter says.
  if (action === 'applications') filter = { ...filter, status: 'pending' }
  // Papers expiring soon are found by reading active drivers in batches until a page is full.
  const expiring = table === 'drivers' && filter.status === 'expiring'
  if (expiring) requireValue(offset === 0)
  const limit = exporting ? 100 : pageSize
  /** @type {Record<string, any>} */
  let query = {}
  if (table === 'orders') {
    const { areaId, ...others } = filter
    if (filter.status === 'overdue') {
      const rest = filters({ ...others, status: '' }, db.command)
      const due = overdueQuery(db.command, now)
      query = Object.keys(rest).length ? db.command.and([rest, due]) : due
    } else query = filters(others, db.command)
    // A key area filters by itself; a city includes the key areas inside it.
    if (areaId) query = scoped(db, { scope: [value(areaId, 100)] }, query)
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
  // 姓名 / 车牌 / 手机号 search: an exact match on whichever the keyword looks like.
  if (table === 'drivers' && filter.keyword) query = { ...query, ...keywordQuery(filter.keyword) }
  // A role limited to some areas sees only their orders and drivers.
  if (table === 'orders' || table === 'drivers') query = scoped(db, { scope }, query, table)
  const read = (cursor, size, skip = 0) => {
    const q = olderRows(db, query, cursor, skip)
    return db.find(table, q, {
      fields: fields[table],
      sort: newest,
      limit: size,
      offset: skip,
    })
  }
  let data
  if (expiring) {
    // Keep reading older active drivers until the page is full or none are left. The next page
    // continues after the last row returned, so skipped rows are never lost.
    const batch = 200
    data = []
    let cursor = before
    for (;;) {
      const rows = await read(cursor, batch)
      for (const row of rows) {
        if (expiryNote(row.expiry, now)) data.push(row)
        if (data.length === limit) break
      }
      if (data.length === limit || rows.length < batch) break
      const last = rows[rows.length - 1]
      cursor = { id: last._id, createdAt: last.createdAt }
    }
  } else data = await read(before, limit, offset)
  // Every exported page is audited with its filter and size, so a run cannot skip the record by
  // starting from a crafted cursor or offset.
  if (exporting)
    await log(
      db,
      adminId,
      action,
      table,
      JSON.stringify({ filter, before: before ?? null, offset }) + ' / ' + data.length + ' 条',
    )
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
  const drivers =
    table === 'orders' && !exporting
      ? await byIds(
          db,
          'drivers',
          data.map((row) => row.driverId),
          ['_id', 'name', 'plate'],
        )
      : new Map()
  const driverName = (id) => {
    const d = drivers.get(id)
    return d ? [d.name, d.plate].filter(Boolean).join(' · ') : ''
  }
  const items = data.map((row) => {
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
          revision: row.reviewRevision,
          changed: !!row.changedAt,
          score: currentScore(row, now),
          dispatchEnabled: row.dispatchEnabled !== false,
          areaId: row.areaId || '',
        }
      case 'orders':
        // Export-only columns: exportOrders alone needs the export permission.
        return exporting
          ? {
              ...orderView(row),
              acceptedAt: row.acceptedAt || '',
              boardedAt: row.boardedAt || '',
              meters: row.fare?.meters ?? row.estimateMeters ?? '',
            }
          : { ...orderView(row), driver: driverName(row.driverId), overdue: overdue(row, now) }
      case 'feedback':
        return { _id, content: redact(content), createdAt, handled }
      default:
        return { ...row, target: redact(row.target), detail: redact(row.detail) }
    }
  })
  // Pages counted by offset know their total; the 证件到期 scan and export pages do not.
  let total
  if (table === 'orders' && !exporting)
    total = await orderTotal(
      db,
      query,
      JSON.stringify([filter, [...scope].sort()]),
      now,
      !!before || offset > 0,
    )
  else if (!expiring && !exporting) total = await db.count(table, query)
  return { items, more: data.length === limit, ...(total === undefined ? {} : { total }) }
}

module.exports = { list }
