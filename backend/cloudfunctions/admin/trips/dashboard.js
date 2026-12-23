const { leaseMs, dayStart } = require('../shared/contracts')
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
  const promise = measure(db, now, scope)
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
async function measure(db, now, scope) {
  const c = db.command
  const midnight = dayStart(now)
  const onlineQuery = { online: true, status: 'active', lastSeenAt: c.gte(now - leaseMs) }
  const result = await db.dailyCalls(
    midnight,
    now,
    {
      ...queries(c, now, midnight),
      online: ['driverPresence', onlineQuery],
      available: ['driverPresence', { ...onlineQuery, activeOrderId: '' }],
      completed: ['orders', { completedAt: c.gte(midnight) }],
      expired: ['orders', { expiredAt: c.gte(midnight) }],
    },
    scope,
  )
  return summary(result, now)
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
