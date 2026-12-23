// The detail windows. Each view is audited before it is returned.
const {
  acceptanceRate,
  completionRate,
  averageRating,
  recentCancels,
  stats,
  currentScore,
} = require('./shared/quality')
const { expiryState } = require('./shared/documents')
const { ownedUploads } = require('./shared/postgres/index.cjs')
const { requireValue, value, orderView, orderSummaryFields, mask } = require('./core/policy')
const { inScope, scoped, redact } = require('./core/operations')
const { newest, pageSize } = require('./core/pagination')
const { log } = require('./core/audit')
const { links } = require('./core/files')
const { areaOptions } = require('./platform/rules')
const { overdue } = require('./trips/recovery')
const { dispatchFlags } = require('./trips/orderops')
const risk = require('./trips/risk')

// 司机审核 opens applicants with applicantDetail; 司机管理 opens any driver with driverDetail.
async function driverDetail(db, admin, role, id, action = 'driverDetail') {
  const d = await db.read('drivers', value(id, 100))
  requireValue(
    d && (action === 'applicantDetail' ? d.status === 'pending' : d.status !== 'deleted'),
    action === 'applicantDetail' ? '申请不存在或已处理' : '司机不存在',
  )
  inScope(role, d.areaId)
  await log(db, admin._id, action, id)
  // Reviewers pick the service area while approving.
  const areas =
    action === 'applicantDetail'
      ? (await areaOptions(db, { action }, role)).items
          .filter((a) => a.kind === 'city' && a.enabled)
          .map((a) => ({ _id: a._id, name: a.name }))
      : undefined
  const s = stats(d.stats)
  const now = Date.now()
  const complaints = await db.count('tickets', { driverId: d._id, kind: 'complaint' })
  return {
    _id: d._id,
    revision: d.reviewRevision,
    name: d.name,
    phone: mask(d.phone),
    plate: d.plate,
    vehicleModel: d.vehicleModel,
    seats: d.seats || 0,
    status: d.status,
    reason: redact(d.reason) || '',
    expiry: d.expiry || {},
    papers: expiryState(d.expiry, now),
    photos: await links(await ownedUploads(db, d.boundOpenid, d.photos)),
    changes: d.changes
      ? {
          ...d.changes,
          photos: await links(await ownedUploads(db, d.boundOpenid, d.changes.photos)),
          submittedAt: d.changedAt || 0,
        }
      : null,
    changeReason: d.changeReason || '',
    score: currentScore(d, now),
    dispatchEnabled: d.dispatchEnabled !== false,
    areaId: d.areaId || '',
    faceCheck: d.faceCheck || null,
    // A role limited to some areas must choose one of them; others may leave the driver unrestricted.
    ...(areas ? { areas, global: !role.scope?.length } : {}),
    quality: {
      accepted: s.accepted,
      completed: s.completed,
      declined: s.declined,
      missed: s.missed,
      acceptance: Math.round(acceptanceRate(s) * 100),
      completion: Math.round(completionRate(s) * 100),
      rating: Math.round(averageRating(s) * 10) / 10,
      ratings: s.ratingCount,
      cancels: recentCancels(s, now),
      deductions: s.deductions,
      complaints,
    },
  }
}

async function passengerDetail(db, admin, role, id) {
  const u = await db.read('users', value(id, 100))
  requireValue(u && u.role === 'passenger', '乘客不存在')
  await log(db, admin._id, 'passengerDetail', id)
  // Passengers belong to no area, but a limited role sees only their trips and tickets there.
  const orders = await db.find('orders', scoped(db, role, { passengerOpenid: u._id }), {
    sort: newest,
    limit: pageSize,
    fields: orderSummaryFields,
  })
  const about = await db.find('tickets', scoped(db, role, { passengerOpenid: u._id }), {
    sort: newest,
    limit: pageSize,
    fields: ['_id', 'createdAt', 'kind', 'fromRole', 'category', 'status', 'fault'],
  })
  const st = u.stats || {}
  return {
    _id: u._id,
    phone: mask(u.phone),
    nickname: u.nickname || '',
    status: u.status,
    createdAt: u.createdAt,
    flagged: !!u.flagged,
    orders: st.orders || 0,
    completed: st.completed || 0,
    cancelled: st.cancelled || 0,
    complaints: st.complaints || 0,
    completion: st.orders ? Math.round(((st.completed || 0) * 100) / st.orders) : null,
    history: orders.map((o) => orderView(o)),
    tickets: about.map((t) => ({
      _id: t._id,
      createdAt: t.createdAt,
      kind: t.kind,
      fromRole: t.fromRole,
      category: t.category,
      status: t.status,
      fault: t.fault || '',
    })),
  }
}

async function orderDetail(db, admin, role, id) {
  const row = await db.read('orders', value(id, 100))
  requireValue(row, '订单不存在')
  inScope(role, row.areaId, row.zoneId)
  const driver = row.driverId ? await db.read('drivers', row.driverId) : null
  const sensitive = role.permissions.includes('sensitive')
  await log(db, admin._id, 'orderDetail', id, sensitive ? '含行程轨迹与通话记录' : '')
  const now = Date.now()
  const fare = row.fare || null
  const silentMinutes = await risk.silentMinutes(db, row, now)
  return {
    ...orderView(row, true),
    assignment: { driverId: row.driverId, acceptedAt: row.acceptedAt, redispatches: row.redispatches || 0 },
    reason: redact(row.reason),
    note: row.note || '',
    canResolve: admin.canResolveOrders === true && overdue(row, now) && row.status !== 'riding',
    canCloseTrip: admin.canResolveOrders === true && (await risk.closable(db, row, now, silentMinutes)),
    silentMinutes,
    ...dispatchFlags(row, now, role.permissions),
    driver: driver ? driver.name + ' · ' + driver.plate : '—',
    estimateMeters: row.estimateMeters || 0,
    meters: fare?.meters ?? null,
    seconds:
      fare?.seconds ?? (row.boardedAt ? Math.round(((row.completedAt || now) - row.boardedAt) / 1000) : null),
    waitSeconds: fare?.waitSeconds ?? null,
    fareLines: fare?.lines || [],
    adjustments: Array.isArray(row.adjustments) ? row.adjustments : [],
    contactCount: Array.isArray(row.contacts) ? row.contacts.length : 0,
    sensitive: sensitive ? await risk.sensitive(db, row) : null,
  }
}
module.exports = { driverDetail, passengerDetail, orderDetail }
