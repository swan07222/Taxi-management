const { deny, authorize, roleOf, redact, inScope, scoped } = require('./operations')
const { dispatchFlags, assignCandidates } = require('./orderops')
const {
  authenticate,
  requireSession,
  requireValue,
  value,
  settingsInput,
  orderView,
  orderSummaryFields,
  mask,
} = require('./policy')
const { overdue } = require('./recovery')
const { dispatch } = require('./dispatch')
const { dashboard } = require('./dashboard')
const { log } = require('./audit')
const { list } = require('./lists')
const { newest, pageSize } = require('./pagination')
const { mutate, isMutation } = require('./mutations')
const { ownedUploads } = require('./postgres.cjs')
const { links } = require('./files')
const { expiryState } = require('./documents')
const { acceptanceRate, completionRate, averageRating, recentCancels, stats } = require('./quality')
const staff = require('./staff')
const tickets = require('./tickets')
const risk = require('./risk')
const rules = require('./rules')
const content = require('./content')

// Dropdowns never need polygons or pricing. Apply the role's scope before loading area records.
async function areaOptions(db, { action }, role) {
  const global = !role.scope.length
  const query = global ? {} : { _id: db.command.in(role.scope) }
  const namesOnly = action === 'announcementAreas'
  const rows = await db.find('areas', query, {
    fields: namesOnly ? ['_id', 'name'] : ['_id', 'name', 'kind', 'enabled'],
    sort: [['createdAt', 'asc']],
    limit: null,
  })
  return {
    global,
    items: rows.map(({ _id, name, kind, enabled }) =>
      namesOnly ? { _id, name } : { _id, name, kind, enabled },
    ),
  }
}
const readers = {
  driverAreas: areaOptions,
  orderAreas: areaOptions,
  dispatch: (db, input, role) => dispatch(db, Date.now(), input.bounds, role.scope),
  assignCandidates: (db, input, role) => assignCandidates(db, input, role),
  dashboard: (db, _input, role) => dashboard(db, Date.now(), role.scope),
  settings: async (db) => {
    const data = await db.read('settings', 'default')
    return data
      ? settingsInput({ ...data, radiusMeters: Math.min(2500, data.radiusMeters) }, { allowEmptyCity: true })
      : { radiusMeters: 2500, orderTimeoutSeconds: 300, serviceCity: '', announcement: '' }
  },
  staff: (db, input) => staff.staffList(db, input),
  logins: (db, input) => staff.logins(db, input),
  roles: (db) => staff.roles(db),
  tickets: (db, input, role) => tickets.tickets(db, input, role),
  alerts: (db, input, role) => risk.alerts(db, input, role),
  rules: (db) => rules.rules(db),
  areas: (db) => rules.areas(db),
  spots: (db) => rules.spots(db),
  hotSpots: (db, _input, role) => rules.hotSpots(db, Date.now(), role.scope),
  announcementAreas: areaOptions,
  announcements: (db, input) => content.announcements(db, input),
  dictionary: (db) => content.dictionary(db),
  versions: (db, input) => content.versions(db, input),
  jobs: (db, input) => content.jobs(db, input),
  blacklist: (db, input) => content.blacklist(db, input),
}

// Badge counts for the console menu. Each is 0 for a section the role cannot open.
async function pendingCount(db, role, includeIds) {
  const can = (section) => role.permissions.includes(section)
  const open = (kind) => scoped(db, role, { handled: false, ...(kind ? { kind } : {}) })
  const calls =
    includeIds && can('alerts')
      ? await db.find(
          'alerts',
          scoped(db, role, {
            kind: 'sos',
            handled: false,
            responseState: db.command.in(['open', 'escalated']),
          }),
          {
            fields: ['_id', 'responseState', 'respondedAt'],
            sort: [['createdAt', 'desc']],
            limit: 500,
          },
        )
      : undefined
  return {
    ...(calls
      ? {
          unacknowledged: calls.map((c) => c._id + ':' + (c.respondedAt || 0)),
        }
      : {}),
    pending: can('applications') ? await db.count('drivers', scoped(db, role, { status: 'pending' })) : 0,
    alerts: can('alerts') ? await db.count('alerts', open()) : 0,
    sos: can('alerts') ? await db.count('alerts', open('sos')) : 0,
  }
}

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
    score: d.score ?? 100,
    dispatchEnabled: d.dispatchEnabled !== false,
    areaId: d.areaId || '',
    faceCheck: d.faceCheck || null,
    ...(areas ? { areas } : {}),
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
  inScope(role, row.areaId)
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
  if (action === 'pendingCount') return pendingCount(db, await roleOf(db, admin), input.includeIds === true)
  const role = await authorize(db, admin, action)
  if (Object.hasOwn(readers, action)) return readers[action](db, input, role)
  switch (action) {
    case 'sosTicket': {
      const secret = process.env.REALTIME_SECRET
      if (!secret || Buffer.byteLength(secret) < 32 || role.scope.length > 30) return { ticket: '' }
      const channels = role.scope.length ? role.scope.map((id) => 'sos:' + id) : ['sos']
      return {
        ticket: require('jsonwebtoken').sign({ channels, browser: true }, secret, {
          audience: 'jdl-live',
          jwtid: require('node:crypto').randomUUID(),
          expiresIn: 120,
        }),
      }
    }
    case 'sosContact': {
      if (!role.permissions.includes('sensitive')) throw deny()
      const row = await db.read('alerts', value(id, 100))
      requireValue(row && row.kind === 'sos' && !row.handled, '求助不存在或已处理')
      inScope(role, row.areaId)
      const reporter = risk.reporterOf(row)
      const driver = reporter === 'driver'
      const reporterId = reporter && (driver ? row.driverId : row.passengerOpenid)
      const person = reporterId && (await db.read(driver ? 'drivers' : 'users', reporterId))
      const match = /（(-?\d{1,3}\.\d{5}),(-?\d{1,2}\.\d{5})）$/.exec(row.detail)
      const point = row.locationErased
        ? ''
        : row.location
          ? row.location.latitude.toFixed(5) + ',' + row.location.longitude.toFixed(5)
          : match && Math.abs(+match[1]) <= 180 && Math.abs(+match[2]) <= 90
            ? match[2] + ',' + match[1]
            : ''
      await log(db, admin._id, action, id)
      return { phone: /^1\d{10}$/.test(person?.phone || '') ? person.phone : '', point }
    }
    case 'driverDetail':
    case 'applicantDetail':
      return driverDetail(db, admin, role, id, action)
    case 'passengerDetail':
      return passengerDetail(db, admin, role, id)
    case 'orderDetail':
      return orderDetail(db, admin, role, id)
    case 'ticketDetail': {
      const detail = await tickets.ticketDetail(db, id, role)
      await log(db, admin._id, action, id)
      return detail
    }
    default:
      return list(db, admin._id, input, Date.now(), role.scope)
  }
}
module.exports = { handleAdmin }
