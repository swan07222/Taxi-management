const { leaseMs, dayStart } = require('./contracts')
const { overdueQuery } = require('./recovery')

const snapshotMs = 10000
const dayMs = 86400000
// Share only aggregate numbers for a short interval within one warm function instance, one
// snapshot per data scope.
const snapshots = new WeakMap()
/** @param {string[]} [scope] area ids of a limited staff role; empty means every area */
function dashboard(db, now, scope = []) {
  if (!snapshots.has(db)) snapshots.set(db, new Map())
  const cache = snapshots.get(db)
  const key = [...scope].sort().join('\n')
  const cached = cache.get(key)
  if (cached && cached.until > now) return cached.promise
  const promise = scope.length ? measureAreas(db, now, scope) : measure(db, now)
  cache.set(key, {
    until: Math.min(now + snapshotMs, dayStart(now) + dayMs),
    promise,
  })
  promise.catch(() => {
    if (cache.get(key)?.promise === promise) cache.delete(key)
  })
  return promise
}
// Today's counts and the work waiting for staff, keyed by the result field.
function queries(c, now, midnight) {
  const backlogCutoff = now - 60000
  const yesterday = (field) => c.and([{ [field]: c.gte(midnight - dayMs) }, { [field]: c.lt(now - dayMs) }])
  return {
    priorcalls: ['orders', yesterday('createdAt')],
    priorcompleted: ['orders', yesterday('completedAt')],
    priorexpired: ['orders', yesterday('expiredAt')],
    priorcancelled: ['orders', c.and([yesterday('createdAt'), { status: 'cancelled' }])],
    // Complaints filed today against today's calls, and work waiting for staff.
    complaints: ['tickets', { kind: 'complaint', createdAt: c.gte(midnight) }],
    openTickets: ['tickets', { status: c.in(['open', 'assigned']) }],
    openAlerts: ['alerts', { handled: false }],
    delayed: ['orders', { notifyPending: true, notifyAt: c.lte(backlogCutoff) }],
    expiryBacklog: ['orders', { status: 'pending', expiresAt: c.lte(backlogCutoff) }],
    overdue: ['orders', overdueQuery(c, now)],
    pending: ['drivers', { status: 'pending' }],
  }
}
async function measure(db, now) {
  const c = db.command
  const midnight = dayStart(now)
  const onlineQuery = { online: true, status: 'active', lastSeenAt: c.gte(now - leaseMs) }
  const result = await db.dailyCalls(midnight, now, {
    ...queries(c, now, midnight),
    online: ['driverPresence', onlineQuery],
    available: ['driverPresence', { ...onlineQuery, activeOrderId: '' }],
    completed: ['orders', { completedAt: c.gte(midnight) }],
    expired: ['orders', { expiredAt: c.gte(midnight) }],
  })
  return summary(result, now)
}
// The same figures for a role limited to some areas. dailyCalls covers every area, so this
// counts with area conditions instead; the acceptance time is averaged over today's calls.
async function measureAreas(db, now, scope) {
  const c = db.command
  const midnight = dayStart(now)
  const area = { areaId: c.in(scope) }
  const within = (query) => (typeof query === 'function' ? c.and([query, area]) : { ...query, ...area })
  const counts = Object.entries({
    ...queries(c, now, midnight),
    completed: ['orders', { completedAt: c.gte(midnight) }],
    expired: ['orders', { expiredAt: c.gte(midnight) }],
    cancelled: ['orders', { status: 'cancelled', createdAt: c.gte(midnight) }],
    waiting: ['orders', { status: 'pending', expiresAt: c.gt(now) }],
  })
  const values = await Promise.all(counts.map(([, [table, query]]) => db.count(table, within(query))))
  const result = Object.fromEntries(counts.map(([key], i) => [key, values[i]]))
  const today = await db.find(
    'orders',
    { ...area, createdAt: c.gte(midnight) },
    { fields: ['createdAt', 'acceptedAt'], limit: 5000 },
  )
  const accepted = today.filter((o) => o.acceptedAt)
  const [oldest] = await db.find(
    'orders',
    { ...area, status: 'pending', expiresAt: c.gt(now) },
    { fields: ['createdAt'], sort: [['createdAt', 'asc']], limit: 1 },
  )
  // Presence rows carry no area: count the role's on-duty drivers through their records.
  const onDuty = await db.find(
    'drivers',
    { ...area, status: 'active', online: true },
    { fields: ['_id'], limit: 2000 },
  )
  const ids = onDuty.map((d) => d._id)
  const live = { _id: c.in(ids), online: true, status: 'active', lastSeenAt: c.gte(now - leaseMs) }
  return summary(
    {
      ...result,
      calls: today.length,
      accepted: accepted.length,
      ms: accepted.length
        ? accepted.reduce((sum, o) => sum + (o.acceptedAt - o.createdAt), 0) / accepted.length
        : null,
      oldest: oldest?.createdAt ?? null,
      online: ids.length ? await db.count('driverPresence', live) : 0,
      available: ids.length ? await db.count('driverPresence', { ...live, activeOrderId: '' }) : 0,
    },
    now,
  )
}
function summary(result, now) {
  const {
    delayed,
    expiryBacklog,
    overdue: overdueCount,
    pending,
    online,
    available,
    completed,
    expired,
    ms,
    calls,
    cancelled,
    waiting,
    oldest,
    accepted,
    complaints,
    openTickets,
    openAlerts,
  } = result
  return {
    priorcalls: result.priorcalls,
    priorcompleted: result.priorcompleted,
    priorexpired: result.priorexpired,
    priorcancelled: result.priorcancelled,
    complaints: complaints ?? 0,
    complaintRate: calls ? Math.round(((complaints ?? 0) * 1000) / calls) / 10 : null,
    openTickets: openTickets ?? 0,
    openAlerts: openAlerts ?? 0,
    delayed,
    expiryBacklog,
    overdue: overdueCount,
    pending,
    online,
    available,
    calls,
    completed,
    expired,
    cancelled,
    waiting,
    longestWaitSeconds: oldest == null ? null : Math.max(0, Math.floor((now - oldest) / 1000)),
    acceptanceRate: calls ? Math.round((accepted * 1000) / calls) / 10 : null,
    cancellationRate: calls ? Math.round((cancelled * 1000) / calls) / 10 : null,
    acceptanceSeconds: Number.isFinite(ms) ? Math.round(ms / 1000) : null,
  }
}

module.exports = { dashboard }
