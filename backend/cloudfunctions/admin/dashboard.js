const { leaseMs, dayStart } = require('./contracts')
const { overdueQuery } = require('./recovery')

const snapshotMs = 10000
const dayMs = 86400000
// Share only aggregate numbers for a short interval within one warm function instance.
const snapshots = new WeakMap()
function dashboard(db, now) {
  const cached = snapshots.get(db)
  if (cached && cached.until > now) return cached.promise
  const promise = measure(db, now)
  snapshots.set(db, {
    until: Math.min(now + snapshotMs, dayStart(now) + dayMs),
    promise,
  })
  promise.catch(() => {
    if (snapshots.get(db)?.promise === promise) snapshots.delete(db)
  })
  return promise
}
async function measure(db, now) {
  const c = db.command
  const midnight = dayStart(now)
  const onlineQuery = { online: true, status: 'active', lastSeenAt: c.gte(now - leaseMs) }
  const backlogCutoff = now - 60000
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
  } = await db.dailyCalls(midnight, now, {
    // Complaints filed today against today's calls, and work waiting for staff.
    complaints: ['tickets', { kind: 'complaint', createdAt: c.gte(midnight) }],
    openTickets: ['tickets', { status: c.in(['open', 'assigned']) }],
    openAlerts: ['alerts', { handled: false }],
    delayed: ['orders', { notifyPending: true, notifyAt: c.lte(backlogCutoff) }],
    expiryBacklog: ['orders', { status: 'pending', expiresAt: c.lte(backlogCutoff) }],
    overdue: ['orders', overdueQuery(c, now)],
    pending: ['drivers', { status: 'pending' }],
    online: ['driverPresence', onlineQuery],
    available: ['driverPresence', { ...onlineQuery, activeOrderId: '' }],
    completed: ['orders', { completedAt: c.gte(midnight) }],
    expired: ['orders', { expiredAt: c.gte(midnight) }],
  })
  return {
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
