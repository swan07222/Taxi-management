const { authorize, redact } = require('./operations')
const {
  authenticate,
  requireSession,
  requireValue,
  value,
  settingsInput,
  orderView,
  mask,
} = require('./policy')
const { overdue } = require('./recovery')
const { dispatch } = require('./dispatch')
const { dashboard } = require('./dashboard')
const { log } = require('./audit')
const { list } = require('./lists')
const { mutate, isMutation } = require('./mutations')
const { links } = require('./files')
const { expiryState } = require('./documents')
const { acceptanceRate, completionRate, averageRating, recentCancels, stats } = require('./quality')
const staff = require('./staff')
const tickets = require('./tickets')
const risk = require('./risk')
const rules = require('./rules')
const content = require('./content')

// Read-only actions besides the generic lists in lists.js.
const readers = {
  dispatch: (db, input) => dispatch(db, Date.now(), input.bounds),
  pendingCount: async (db) => ({ pending: await db.count('drivers', { status: 'pending' }) }),
  dashboard: (db) => dashboard(db, Date.now()),
  settings: async (db) => {
    const data = await db.read('settings', 'default')
    return data
      ? settingsInput({ ...data, radiusMeters: Math.min(2500, data.radiusMeters) }, { allowEmptyCity: true })
      : { radiusMeters: 2500, orderTimeoutSeconds: 300, serviceCity: '', announcement: '' }
  },
  staff: (db, input) => staff.staffList(db, input),
  logins: (db, input) => staff.logins(db, input),
  roles: (db) => staff.roles(db),
  tickets: (db, input) => tickets.tickets(db, input),
  alerts: (db, input) => risk.alerts(db, input),
  rules: (db) => rules.rules(db),
  areas: (db) => rules.areas(db),
  spots: (db) => rules.spots(db),
  hotSpots: (db) => rules.hotSpots(db, Date.now()),
  announcements: (db, input) => content.announcements(db, input),
  dictionary: (db) => content.dictionary(db),
  versions: (db, input) => content.versions(db, input),
  jobs: (db, input) => content.jobs(db, input),
  blacklist: (db, input) => content.blacklist(db, input),
}

function inScope(role, areaId) {
  requireValue(!role.scope.length || role.scope.includes(areaId || ''), '该记录不在您的数据范围内')
}

async function driverDetail(db, admin, role, id) {
  const d = await db.read('drivers', value(id, 100))
  requireValue(d && d.status !== 'deleted', '司机不存在')
  inScope(role, d.areaId)
  await log(db, admin._id, 'driverDetail', id)
  const s = stats(d.stats)
  const now = Date.now()
  const complaints = await db.count('tickets', { driverId: d._id, kind: 'complaint' })
  return {
    _id: d._id,
    name: d.name,
    phone: mask(d.phone),
    plate: d.plate,
    vehicleModel: d.vehicleModel,
    seats: d.seats || 0,
    status: d.status,
    reason: redact(d.reason) || '',
    expiry: d.expiry || {},
    papers: expiryState(d.expiry, now),
    photos: await links(d.photos),
    changes: d.changes
      ? { ...d.changes, photos: await links(d.changes.photos), submittedAt: d.changedAt || 0 }
      : null,
    changeReason: d.changeReason || '',
    score: d.score ?? 100,
    dispatchEnabled: d.dispatchEnabled !== false,
    areaId: d.areaId || '',
    faceCheck: d.faceCheck || null,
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

async function passengerDetail(db, admin, id) {
  const u = await db.read('users', value(id, 100))
  requireValue(u && u.role === 'passenger', '乘客不存在')
  await log(db, admin._id, 'passengerDetail', id)
  const newest = [
    ['createdAt', 'desc'],
    ['_id', 'desc'],
  ]
  const orders = await db.find('orders', { passengerOpenid: u._id }, { sort: newest, limit: 20 })
  const about = await db.find('tickets', { passengerOpenid: u._id }, { sort: newest, limit: 20 })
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
  inScope(role, row.areaId)
  const driver = row.driverId ? await db.read('drivers', row.driverId) : null
  const sensitive = role.permissions.includes('sensitive')
  await log(db, admin._id, 'orderDetail', id, sensitive ? '含行程轨迹与通话记录' : '')
  const now = Date.now()
  const fare = row.fare || null
  return {
    ...orderView(row, true),
    reason: redact(row.reason),
    note: row.note || '',
    canResolve: admin.canResolveOrders === true && overdue(row, now) && row.status !== 'riding',
    canCloseTrip: admin.canResolveOrders === true && overdue(row, now) && row.status === 'riding',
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

async function handleAdmin(db, auth, input) {
  requireValue(input && typeof input.action === 'string' && !Array.isArray(input))
  const { action, id } = input
  if (action === 'login') return staff.login(db, input, Date.now())
  const session = authenticate(auth)
  if (isMutation(action)) return mutate(db, session, input)
  const admin = await db.read('admins', session.id)
  requireSession(admin, session)
  // An account given a new password must replace it before anything else.
  if (admin.mustChangePassword === true) requireValue(false, '请先修改初始密码')
  const role = await authorize(db, admin, action)
  if (Object.hasOwn(readers, action)) return readers[action](db, input)
  switch (action) {
    case 'driverDetail':
      return driverDetail(db, admin, role, id)
    case 'passengerDetail':
      return passengerDetail(db, admin, id)
    case 'orderDetail':
      return orderDetail(db, admin, role, id)
    case 'ticketDetail':
      await log(db, admin._id, action, id)
      return tickets.ticketDetail(db, id)
    default:
      return list(db, admin._id, input, Date.now(), role.scope)
  }
}
module.exports = { handleAdmin }
