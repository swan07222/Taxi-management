// Staff console: data scope, account hierarchy, login lockout, export audit and ticket privacy.
const test = require('node:test')
const assert = require('node:assert/strict')
const { issue } = require('../backend/cloudfunctions/admin/core/policy')
const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
const staff = require('../backend/cloudfunctions/admin/people/staff')
const bcrypt = require('../backend/cloudfunctions/admin/node_modules/bcryptjs')

const secret = 'local-unit-test-secret-never-used-on-cloud'
const password = 'local-test'
const hash = bcrypt.hashSync(password, 4)
const day = 86400000
const nextYear = new Date(Date.now() + 365 * day).toISOString().slice(0, 10)
const soon = new Date(Date.now() + 10 * day).toISOString().slice(0, 10)

function useSecret(t) {
  const saved = process.env.ADMIN_TOKEN_SECRET
  process.env.ADMIN_TOKEN_SECRET = secret
  t.after(() => {
    if (saved === undefined) delete process.env.ADMIN_TOKEN_SECRET
    else process.env.ADMIN_TOKEN_SECRET = saved
  })
}

// In-memory tables with the query operators the staff service uses. Transactions run one at a
// time, standing in for PostgreSQL row locks.
function fixture() {
  const tables = {
    admins: {},
    adminLogs: {},
    feedPosts: { f: { _id: 'f', status: 'pending' } },
    adminLogins: {},
    staffRoles: {},
    areas: { n: { _id: 'n', name: '北区' }, s: { _id: 's', name: '南区' } },
    drivers: {},
    driverPresence: {},
    users: {},
    orders: {},
    tickets: {},
    alerts: {},
    blacklist: {},
    recordings: {},
  }
  function matches(row, query) {
    if (typeof query === 'function') return query(row)
    return Object.entries(query).every(([key, value]) =>
      typeof value === 'function' ? value(row[key]) : (row[key] ?? '') === value,
    )
  }
  let lock = Promise.resolve()
  let serial = 0
  const db = {
    command: {
      and: (queries) => (row) => queries.every((query) => matches(row, query)),
      or: (queries) => (row) => queries.some((query) => matches(row, query)),
      lt: (x) => (y) => y < x,
      gte: (x) => (y) => y >= x,
      lte: (x) => (y) => y <= x,
      before:
        ({ createdAt, id }) =>
        (row) =>
          row.createdAt < createdAt || (row.createdAt === createdAt && row._id < id),
      gt: (x) => (y) => y > x,
      in: (values) => (y) => values.includes(y),
      contains: (text) => (y) => typeof y === 'string' && y.includes(text),
      range: (lo, hi) => (y) => y >= lo && y < hi,
    },
    scopedPresence: (scope) => (p) => {
      const d = tables.drivers[p._id]
      return d?.status === 'active' && d.online && scope.includes(d.areaId)
    },
    hotSpots: async (since, scope) => ({
      orders: Object.values(tables.orders).filter((o) => o.boardedAt >= since && scope.includes(o.areaId))
        .length,
    }),
    async dailyCalls(midnight, now, counts, scope) {
      const allowed = (r) => !scope.length || scope.includes(r.areaId)
      const today = Object.values(tables.orders).filter((r) => allowed(r) && r.createdAt >= midnight)
      const accepted = today.filter((r) => r.acceptedAt)
      const metrics = {}
      for (const [key, [table, query]] of Object.entries(counts)) {
        metrics[key] = Object.values(tables[table]).filter((r) => {
          const owner = table === 'driverPresence' ? tables.drivers[r._id] : r
          return owner && allowed(owner) && matches(r, query)
        }).length
      }
      return {
        ...metrics,
        calls: today.length,
        cancelled: today.filter((r) => r.status === 'cancelled').length,
        accepted: accepted.length,
      }
    },
    runTransaction(fn) {
      const result = lock.then(() => fn(db))
      lock = result.catch(() => undefined)
      return result
    },
    read: async (t, id) => structuredClone(tables[t][id] || null),
    advisory: async () => undefined,
    update: async (t, id, values) => Object.assign(tables[t][id], values),
    set: async (t, id, values) => {
      tables[t][id] = { ...values, _id: id }
    },
    add: async (t, id, values) => {
      if (tables[t][id]) return false
      tables[t][id] = { ...values, _id: id }
      return true
    },
    remove: async (t, id) => {
      delete tables[t][id]
    },
    insert: async (t, values) => {
      const id = t + ++serial
      tables[t][id] = { ...values, _id: id }
      return id
    },
    count: async (t, q) => Object.values(tables[t]).filter((r) => matches(r, q)).length,
    find: async (t, q, { sort = [], offset = 0, limit = 20, fields } = {}) => {
      const rows = Object.values(tables[t]).filter((r) => matches(r, q))
      rows.sort((a, b) => {
        for (const [k, dir] of sort)
          if (a[k] !== b[k]) return (a[k] < b[k] ? -1 : 1) * (dir === 'asc' ? 1 : -1)
        return 0
      })
      return rows
        .slice(offset, limit === null ? undefined : offset + limit)
        .map((r) => structuredClone(fields ? Object.fromEntries(fields.map((k) => [k, r[k]])) : r))
    },
  }
  return { db, tables }
}

async function account(tables, id, staffRole, extra = {}) {
  tables.admins[id] = {
    _id: id,
    username: id,
    staffRole,
    status: 'active',
    sessionVersion: 0,
    passwordHash: hash,
    ...extra,
  }
  return 'Bearer ' + (await issue(tables.admins[id], password))
}

// Two areas, north (n) and south (s), with a driver, an order, a ticket and an alert in each.
function seed(tables) {
  const papers = { license: nextYear, vehicleLicense: nextYear, permit: nextYear, insurance: nextYear }
  const numbers = { dn: 1, ds: 2, dx: 3, ap: 4 }
  const driver = (id, areaId, status = 'active') => ({
    _id: id,
    name: '王师傅',
    plate: '吉H1234' + numbers[id],
    vehicleModel: '捷达',
    phone: '1390000000' + numbers[id],
    status,
    areaId,
    expiry: papers,
    createdAt: 1,
    stats: { cancels: [] },
    reviewRevision: 'r1',
  })
  tables.drivers.dn = driver('dn', 'n')
  tables.drivers.ds = driver('ds', 's')
  tables.drivers.dx = driver('dx', '')
  tables.drivers.ap = { ...driver('ap', '', 'pending'), boundOpenid: 'u' }
  tables.users.p = { _id: 'p', role: 'passenger', status: 'active', phone: '13800000000', createdAt: 1 }
  const order = (id, areaId, extra = {}) => ({
    _id: id,
    areaId,
    status: 'cancelled',
    driverId: areaId === 'n' ? 'dn' : 'ds',
    passengerOpenid: 'p',
    passengerPhone: '13800000000',
    createdAt: Date.now(),
    cancelledAt: 5000,
    pickup: { longitude: 129.5, latitude: 42.9 },
    pickupAddress: areaId + ' 站',
    ...extra,
  })
  tables.orders.on = order('on', 'n')
  tables.orders.os = order('os', 's')
  const ticket = (id, areaId, orderId) => ({
    _id: id,
    kind: 'complaint',
    orderId,
    areaId,
    fromRole: 'passenger',
    fromOpenid: 'p',
    passengerOpenid: 'p',
    driverId: areaId === 'n' ? 'dn' : 'ds',
    category: '绕路',
    content: '司机绕路',
    status: 'open',
    history: [],
    createdAt: 10,
  })
  tables.tickets.tn = ticket('tn', 'n', 'on')
  tables.tickets.ts = ticket('ts', 's', 'os')
  tables.alerts.an = {
    _id: 'an',
    kind: 'sos',
    orderId: 'on',
    areaId: 'n',
    detail: '求助',
    handled: false,
    createdAt: 1,
  }
  tables.alerts.as = {
    _id: 'as',
    kind: 'sos',
    orderId: 'os',
    areaId: 's',
    detail: '求助',
    handled: false,
    createdAt: 2,
  }
  tables.staffRoles.north = {
    _id: 'north',
    name: '北区运营',
    permissions: [
      'dashboard',
      'dispatch',
      'drivers',
      'applications',
      'orders',
      'tickets',
      'alerts',
      'passengers',
      'areas',
      'export',
    ],
    scope: ['n'],
  }
}

test('unassigned SOS contacts require scoped sensitive access and leave no number in logs', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const owner = await account(tables, 'alice', 'owner'),
    other = await account(tables, 'bob', 'owner'),
    north = await account(tables, 'north', 'north'),
    support = await account(tables, 'support', 'support')
  tables.staffRoles.north.permissions.push('sensitive')
  tables.alerts.u = {
    _id: 'u',
    kind: 'sos',
    passengerOpenid: 'p',
    responseState: 'open',
    detail: '乘客发起紧急求助，位置 测试（129.12345,42.12345）',
    handled: false,
    createdAt: 10,
  }
  const body = { action: 'sosContact', id: 'u' }
  await assert.rejects(handleAdmin(db, north, body), { status: 403 })
  await assert.rejects(handleAdmin(db, support, body), { status: 403 })
  const pending = async () =>
    (await handleAdmin(db, owner, { action: 'pendingCount', includeIds: true })).unacknowledged
  assert.ok((await pending()).includes('u:0'))
  assert.equal((await handleAdmin(db, owner, { action: 'pendingCount', includeIds: true })).posts, 1)
  assert.deepEqual(await handleAdmin(db, owner, body), { phone: '13800000000', point: '42.12345,129.12345' })
  assert.ok(Object.values(tables.adminLogs).some((l) => l.target === 'u' && l.action === 'sosContact'))
  assert.doesNotMatch(JSON.stringify(tables.adminLogs), /13800000000/)
  Object.assign(tables.alerts.u, { location: { latitude: 42.99, longitude: 129.88 }, locationVersion: 2 })
  assert.equal((await handleAdmin(db, owner, body)).point, '42.99000,129.88000')
  const row = (await handleAdmin(db, owner, { action: 'alerts' })).items.find((r) => r._id === 'u')
  assert.equal(row.locationVersion, 2)
  assert.doesNotMatch(JSON.stringify(row), /42\.99|129\.88|129\.12345/)
  assert.deepEqual(
    (await pending()).filter((id) => id.startsWith('u:')),
    ['u:0'],
  )
  const act = (who, stage) => handleAdmin(db, who, { action: 'handleAlert', stage, id: 'u', note: '已核实' })
  await assert.rejects(act(owner, 'resolved'), /接手/)
  await act(owner, 'claimed')
  assert.ok(!(await pending()).includes('u:0'))
  await assert.rejects(act(other, 'claimed'), /接手/)
  await act(owner, 'investigating')
  await act(owner, 'escalated')
  assert.ok((await pending()).some((id) => id.startsWith('u:')))
  await act(other, 'claimed')
  await assert.rejects(act(owner, 'resolved'), /接手/)
  await act(other, 'resolved')
  assert.equal(tables.alerts.u.responder, 'bob')
  await assert.rejects(handleAdmin(db, owner, body), /已处理/)
})
test('announcement-only staff get scoped names without polygon or global permissions', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const role = tables.staffRoles.north
  role.permissions = ['announcements']
  const auth = await account(tables, 'north', 'north')
  const read = () => handleAdmin(db, auth, { action: 'announcementAreas' })
  assert.deepEqual(await read(), { global: false, items: [{ _id: 'n', name: '北区' }] })
  await assert.rejects(handleAdmin(db, auth, { action: 'areas' }), { status: 403 })
  role.scope = []
  assert.equal((await read()).global, true)
  role.permissions = []
  await assert.rejects(read(), { status: 403 })
})

const outside = { status: 403, message: '该记录不在您的数据范围内' }

test('area-limited roles cannot change drivers, orders, tickets or alerts outside their areas', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const auth = await account(tables, 'north', 'north')
  const call = (input) => handleAdmin(db, auth, input)
  const data = { name: '王师傅', plate: '吉H54321', vehicleModel: '捷达' }
  await assert.rejects(call({ action: 'saveDriver', id: 'ds', data }), outside)
  await assert.rejects(call({ action: 'saveDriver', id: 'dn', data, revision: 'old' }), /资料已更新/)
  await call({ action: 'saveDriver', id: 'dn', data, revision: 'r1' })
  assert.equal(tables.drivers.dn.plate, '吉H54321')
  await assert.rejects(call({ action: 'driverStatus', id: 'ds', enabled: false, reason: '停用' }), outside)
  await assert.rejects(call({ action: 'banDriver', id: 'ds', reason: '投诉', confirmed: true }), outside)
  await assert.rejects(call({ action: 'faceCheck', id: 'ds', passed: true }), outside)
  // Records without an area are outside every limited scope, as in the lists.
  await assert.rejects(call({ action: 'faceCheck', id: 'dx', passed: true }), outside)
  await assert.rejects(
    call({ action: 'reviewDriver', id: 'ap', approve: false, reason: '资料不全' }),
    outside,
  )
  // A driver can move only between the role's own areas.
  await assert.rejects(call({ action: 'driverRules', id: 'dn', dispatchEnabled: true, areaId: 's' }), outside)
  await assert.rejects(call({ action: 'driverRules', id: 'dn', dispatchEnabled: true, areaId: '' }), outside)
  await assert.rejects(call({ action: 'driverRules', id: 'ds', dispatchEnabled: true, areaId: 'n' }), outside)
  await call({ action: 'driverRules', id: 'dn', dispatchEnabled: false, areaId: 'n' })
  // Areas themselves: only the role's own, never a new one, and never one still in use.
  const ring = [
    { longitude: 129.4, latitude: 42.8 },
    { longitude: 129.6, latitude: 42.8 },
    { longitude: 129.5, latitude: 43 },
  ]
  const area = { name: '南区', kind: 'city', polygon: ring, enabled: true }
  await assert.rejects(call({ action: 'saveArea', id: 's', ...area }), outside)
  await assert.rejects(call({ action: 'saveArea', ...area }), outside)
  await assert.rejects(call({ action: 'removeArea', id: 's', confirmed: true }), outside)
  await assert.rejects(call({ action: 'removeArea', id: 'n', confirmed: true }), /仍有司机/)
  assert.ok(tables.areas.n && tables.areas.s)
  assert.equal(tables.drivers.dn.dispatchEnabled, false)
  await assert.rejects(call({ action: 'judgeFault', id: 'os', fault: 'passenger', reason: '核实' }), outside)
  await call({ action: 'judgeFault', id: 'on', fault: 'passenger', reason: '核实' })
  await assert.rejects(
    call({ action: 'resolveTicket', id: 'ts', fault: 'none', resolution: '已处理' }),
    outside,
  )
  await assert.rejects(call({ action: 'closeTicket', id: 'ts', note: '关闭' }), outside)
  await assert.rejects(call({ action: 'assignTicket', id: 'ts' }), outside)
  await assert.rejects(call({ action: 'handleAlert', id: 'as', note: '已联系' }), outside)
  await call({ action: 'handleAlert', id: 'an', stage: 'claimed' })
  await call({ action: 'handleAlert', id: 'an', stage: 'resolved', note: '已联系' })
  await assert.rejects(call({ action: 'saveTicket', kind: 'dispute', category: '车费', content: '多收' }), {
    message: '请填写所属订单编号',
  })
  await assert.rejects(
    call({ action: 'saveTicket', kind: 'dispute', category: '车费', content: '多收', orderId: 'os' }),
    outside,
  )
  await call({ action: 'saveTicket', kind: 'dispute', category: '车费', content: '多收', orderId: 'on' })
  assert.ok(Object.values(tables.tickets).some((r) => r.fromRole === 'staff' && r.areaId === 'n'))
  // Resolving a stuck pickup checks the area as well.
  tables.admins.north.canResolveOrders = true
  Object.assign(tables.orders.os, { status: 'accepted', acceptedAt: 1 })
  await assert.rejects(
    call({ action: 'resolvePickup', id: 'os', expectedStatus: 'accepted', reason: '核实' }),
    outside,
  )
  assert.equal(tables.drivers.ds.status, 'active')
  assert.equal(tables.alerts.as.handled, false)
})

test('area-limited roles read only their areas in tickets, alerts, maps, dashboards and histories', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const auth = await account(tables, 'north', 'north')
  const call = (input) => handleAdmin(db, auth, input)
  Object.assign(tables.areas.n, { kind: 'city', enabled: true, polygon: [[1, 1]], fare: { base: 800 } })
  for (const action of ['driverAreas', 'orderAreas']) {
    const options = await call({ action })
    assert.deepEqual(options, {
      global: false,
      items: [{ _id: 'n', name: '北区', kind: 'city', enabled: true }],
    })
  }
  assert.deepEqual(
    (await call({ action: 'tickets' })).items.map((r) => r._id),
    ['tn'],
  )
  assert.deepEqual(
    (await call({ action: 'alerts' })).items.map((r) => r._id),
    ['an'],
  )
  await assert.rejects(call({ action: 'ticketDetail', id: 'ts' }), outside)
  assert.equal((await call({ action: 'ticketDetail', id: 'tn' }))._id, 'tn')
  const history = (await call({ action: 'passengerDetail', id: 'p' })).history.map((o) => o._id)
  assert.deepEqual(history, ['on'])
  assert.deepEqual(
    (await call({ action: 'passengerDetail', id: 'p' })).tickets.map((r) => r._id),
    ['tn'],
  )
  assert.equal((await call({ action: 'hotSpots' })).orders, 0)
  for (const o of Object.values(tables.orders)) o.boardedAt = Date.now()
  assert.equal((await call({ action: 'hotSpots' })).orders, 1)
  // Active calls on the map: the south call is hidden, and so is the south driver.
  const now = Date.now()
  Object.assign(tables.orders.on, { status: 'accepted' })
  Object.assign(tables.orders.os, { status: 'accepted' })
  for (const id of ['dn', 'ds'])
    tables.driverPresence[id] = {
      _id: id,
      online: true,
      status: 'active',
      lastSeenAt: now,
      plate: tables.drivers[id].plate,
      location: { longitude: 129.5, latitude: 42.9 },
      activeOrderId: '',
    }
  // Only on-duty drivers of the role's areas are looked up for the map.
  Object.assign(tables.drivers.dn, { online: true })
  const map = await call({ action: 'dispatch' })
  assert.deepEqual(map.points.map((p) => p.label).sort(), [tables.drivers.dn.plate, 'n 站'].sort())
  tables.drivers.ap.areaId = 's'
  const dashboard = await call({ action: 'dashboard' })
  assert.equal(dashboard.calls, 1)
  assert.equal(dashboard.openTickets, 1)
  assert.equal(dashboard.openAlerts, 1)
  assert.equal(dashboard.online, 1)
  assert.equal(dashboard.pending, 0)
  assert.deepEqual(await call({ action: 'pendingCount' }), { pending: 0, alerts: 1, sos: 1 })
})

test('ticket details never return openids', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const auth = await account(tables, 'a', 'owner')
  const detail = await handleAdmin(db, auth, { action: 'ticketDetail', id: 'tn' })
  for (const key of ['fromOpenid', 'passengerOpenid']) assert.ok(!(key in detail), key)
  assert.ok(!JSON.stringify(detail).includes('"p"'))
  assert.equal(detail.order._id, 'on')
  assert.equal(detail.content, '司机绕路')
})

test('changing a cancellation away from the driver removes only that order from the driver record', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const auth = await account(tables, 'a', 'owner')
  // This order's entry has already aged out of the kept list; unrelated entries stay.
  tables.orders.on.fault = 'driver'
  tables.drivers.dn.stats = { cancels: [1000, 2000] }
  await handleAdmin(db, auth, { action: 'judgeFault', id: 'on', fault: 'passenger', reason: '乘客责任' })
  assert.deepEqual(tables.drivers.dn.stats.cancels, [1000, 2000])
  await handleAdmin(db, auth, { action: 'judgeFault', id: 'on', fault: 'driver', reason: '司机责任' })
  assert.deepEqual(tables.drivers.dn.stats.cancels, [1000, 2000, 5000])
  await handleAdmin(db, auth, { action: 'judgeFault', id: 'on', fault: 'none', reason: '无责' })
  assert.deepEqual(tables.drivers.dn.stats.cancels, [1000, 2000])
})

test('staff accounts and roles respect the hierarchy and keep an active owner', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  tables.staffRoles.lead = {
    _id: 'lead',
    name: '组长',
    permissions: ['dashboard', 'orders', 'staff'],
    scope: [],
  }
  tables.staffRoles.local = { _id: 'local', name: '北区', permissions: ['dashboard', 'staff'], scope: ['n'] }
  const owner = await account(tables, 'a', 'owner')
  const lead = await account(tables, 'lead', 'lead')
  await account(tables, 'b', 'owner')
  await account(tables, 'v', 'viewer')
  const denied = { status: 403 }
  const create = (auth, username, staffRole) =>
    handleAdmin(db, auth, { action: 'saveStaff', username, staffRole, password: 'abcdefgh123' })
  await assert.rejects(create(lead, 'boss', 'owner'), denied)
  // operations holds sections the lead does not.
  await assert.rejects(create(lead, 'ops', 'operations'), denied)
  await create(lead, 'watcher', 'viewer')
  await assert.rejects(
    handleAdmin(db, lead, {
      action: 'saveRole',
      id: 'spy',
      name: '查看',
      permissions: ['sensitive'],
      scope: [],
    }),
    denied,
  )
  await assert.rejects(
    handleAdmin(db, lead, {
      action: 'saveRole',
      id: 'admin2',
      name: '账号',
      permissions: ['staff'],
      scope: [],
    }),
    denied,
  )
  await assert.rejects(
    handleAdmin(db, lead, {
      action: 'saveRole',
      id: 'owner',
      name: '管理员',
      permissions: ['dashboard', 'staff'],
      scope: [],
    }),
    denied,
  )
  await handleAdmin(db, lead, {
    action: 'saveRole',
    id: 'desk',
    name: '前台',
    permissions: ['orders'],
    scope: [],
  })
  // Owner accounts are changed by owners only.
  await assert.rejects(
    handleAdmin(db, lead, { action: 'resetPassword', id: 'b', password: 'abcdefgh123', confirmed: true }),
    denied,
  )
  await assert.rejects(
    handleAdmin(db, lead, { action: 'saveStaff', id: 'b', staffRole: 'viewer', status: 'disabled' }),
    denied,
  )
  await handleAdmin(db, lead, { action: 'saveStaff', id: 'v', staffRole: 'viewer', status: 'disabled' })
  assert.equal(tables.admins.v.status, 'disabled')
  // A role limited to some areas cannot grant every area or another area.
  const local = await account(tables, 'loc', 'local')
  await assert.rejects(
    handleAdmin(db, local, {
      action: 'saveRole',
      id: 'wide',
      name: '全部',
      permissions: ['dashboard'],
      scope: [],
    }),
    denied,
  )
  await assert.rejects(
    handleAdmin(db, local, {
      action: 'saveRole',
      id: 'south',
      name: '南',
      permissions: ['dashboard'],
      scope: ['s'],
    }),
    denied,
  )
  await handleAdmin(db, local, {
    action: 'saveRole',
    id: 'north2',
    name: '北',
    permissions: ['dashboard'],
    scope: ['n'],
  })
  // Owners may change other owners while one active owner remains.
  await handleAdmin(db, owner, { action: 'saveStaff', id: 'b', staffRole: 'owner', status: 'disabled' })
  assert.equal(tables.admins.b.status, 'disabled')
  tables.admins.b.status = 'active'
  tables.admins.a.status = 'disabled'
  const caller = { _id: 'x', staffRole: 'owner' }
  const role = { permissions: ['staff'], scope: [] }
  await assert.rejects(
    db.runTransaction((tx) =>
      staff.saveStaff(tx, { id: 'b', staffRole: 'viewer', status: 'active' }, caller, role),
    ),
    { message: '至少保留一个启用的管理员账号' },
  )
  assert.equal(tables.admins.b.staffRole, 'owner')
})

test('parallel wrong passwords cannot pass the lockout, and unknown names are not stored', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  await account(tables, 'a', 'owner')
  const guesses = Array.from({ length: 8 }, (_, i) =>
    handleAdmin(db, '', { action: 'login', username: 'a', password: 'wrong-guess-' + i }),
  )
  const results = await Promise.allSettled(guesses)
  assert.ok(results.every((r) => r.status === 'rejected'))
  // Five attempts reached the password check; the rest found the account locked.
  const recorded = Object.values(tables.adminLogins)
  assert.equal(recorded.length, 5)
  assert.ok(tables.admins.a.lockedUntil > Date.now())
  await assert.rejects(handleAdmin(db, '', { action: 'login', username: 'a', password }), /15 分钟/)

  const compare = bcrypt.compare
  let compared = 0
  bcrypt.compare = async (...args) => {
    compared++
    return compare(...args)
  }
  t.after(() => (bcrypt.compare = compare))
  await assert.rejects(handleAdmin(db, '', { action: 'login', username: 'MyPassw0rd!', password: 'x' }))
  assert.equal(compared, 1)
  const unknown = Object.values(tables.adminLogins).find((r) => !r.adminId)
  assert.ok(unknown && !unknown.username.includes('MyPassw0rd'))
  assert.ok(Object.values(tables.adminLogins).every((r) => !r.adminId || r.username === 'a'))
})

test('signing out ends the session on the server', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  const auth = await account(tables, 'v', 'viewer', { mustChangePassword: true })
  await handleAdmin(db, auth, { action: 'logout' })
  assert.equal(tables.admins.v.sessionVersion, 1)
  await assert.rejects(handleAdmin(db, auth, { action: 'logout' }), { status: 401 })
})

test('every export page is audited with its filter and row count', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  const auth = await account(tables, 'a', 'owner')
  for (let i = 0; i < 130; i++)
    tables.orders['o' + (100 + i)] = { _id: 'o' + (100 + i), createdAt: 10, status: 'completed' }
  const page = (extra) =>
    handleAdmin(db, auth, { action: 'exportOrders', filter: { status: 'completed' }, ...extra })
  const first = await page({})
  // A crafted cursor or offset no longer skips the audit.
  await page({ before: { id: 'o200', createdAt: 10 } })
  await page({ offset: 100 })
  const logs = Object.values(tables.adminLogs).filter((r) => r.action === 'exportOrders')
  assert.equal(logs.length, 3)
  assert.match(logs[0].detail, /"status":"completed"/)
  assert.match(logs[0].detail, /100 条/)
  assert.match(logs[1].detail, /"before":\{"id":"o200"/)
  assert.match(logs[2].detail, /30 条/)
  assert.ok('acceptedAt' in first.items[0])
  // The order list itself carries no export-only columns.
  const list = await handleAdmin(db, auth, { action: 'orders', filter: {} })
  assert.ok(!('acceptedAt' in list.items[0]))
})

test('the applications section lists and opens applicants on its own', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  tables.staffRoles.review = { _id: 'review', name: '审核', permissions: ['applications'], scope: [] }
  const auth = await account(tables, 'r', 'review')
  const list = await handleAdmin(db, auth, { action: 'applications', filter: { status: 'active' } })
  assert.deepEqual(
    list.items.map((r) => r._id),
    ['ap'],
  )
  assert.equal((await handleAdmin(db, auth, { action: 'applicantDetail', id: 'ap' }))._id, 'ap')
  await assert.rejects(handleAdmin(db, auth, { action: 'applicantDetail', id: 'dn' }), /申请不存在/)
  await assert.rejects(handleAdmin(db, auth, { action: 'driverDetail', id: 'ap' }), { status: 403 })
  await assert.rejects(handleAdmin(db, auth, { action: 'drivers' }), { status: 403 })
})

test('the expiring papers view pages through every active driver', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  const auth = await account(tables, 'a', 'owner')
  const papers = (insurance) => ({ license: nextYear, vehicleLicense: nextYear, permit: nextYear, insurance })
  // 250 active drivers: the newest 220 have valid papers, the oldest 30 are due soon.
  for (let i = 0; i < 250; i++) {
    const id = 'd' + String(i).padStart(3, '0')
    tables.drivers[id] = {
      _id: id,
      status: 'active',
      createdAt: 1000 - i,
      expiry: papers(i >= 220 ? soon : nextYear),
    }
  }
  const first = await handleAdmin(db, auth, { action: 'drivers', filter: { status: 'expiring' } })
  assert.equal(first.items.length, 20)
  assert.equal(first.more, true)
  const last = first.items.at(-1)
  const second = await handleAdmin(db, auth, {
    action: 'drivers',
    filter: { status: 'expiring' },
    before: { id: last._id, createdAt: last.createdAt },
  })
  assert.equal(second.items.length, 10)
  assert.equal(second.more, false)
  assert.equal(new Set([...first.items, ...second.items].map((r) => r._id)).size, 30)
  assert.ok([...first.items, ...second.items].every((r) => r.papers))
})

test('renewing keeps an SOS watcher signed in for at most twelve hours from sign-in', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  const { authenticate, renew } = require('../backend/cloudfunctions/admin/core/policy')
  const auth = await account(tables, 'a', 'owner')
  const { token } = await handleAdmin(db, auth, { action: 'renew' })
  const session = authenticate(auth)
  assert.equal(authenticate('Bearer ' + token).startedAt, session.startedAt)
  const role = { permissions: ['alerts'] }
  const hour = 3600000
  const late = renew(role, tables.admins.a, session, session.startedAt + 11.5 * hour).token
  const claims = JSON.parse(Buffer.from(late.split('.')[1], 'base64url'))
  assert.equal(claims.exp - claims.iat, 1800)
  assert.throws(() => renew(role, tables.admins.a, session, session.startedAt + 12 * hour), /12 小时/)
  // Only for accounts on SOS duty, and never for a revoked session.
  assert.throws(() => renew({ permissions: ['orders'] }, tables.admins.a, session), /无需续期/)
  tables.admins.a.sessionVersion++
  await assert.rejects(handleAdmin(db, auth, { action: 'renew' }), { status: 401 })
})

test('approval keeps, clears or refuses the area as sent, and never admits a banned plate', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  seed(tables)
  const owner = await account(tables, 'a', 'owner')
  const north = await account(tables, 'north', 'north')
  const review = (auth, extra = {}) =>
    handleAdmin(db, auth, { action: 'reviewDriver', id: 'ap', revision: 'r1', approve: true, ...extra })
  const pending = () => {
    Object.assign(tables.drivers.ap, { status: 'pending', areaId: 'n', photos: {} })
    tables.users.u = { _id: 'u', status: 'active', phone: tables.drivers.ap.phone, applicationId: 'ap' }
  }
  pending()
  const detail = await handleAdmin(db, owner, { action: 'applicantDetail', id: 'ap' })
  assert.deepEqual([detail.global, detail.areaId], [true, 'n'])
  assert.equal((await handleAdmin(db, north, { action: 'applicantDetail', id: 'ap' })).global, false)
  tables.blacklist['plate:' + tables.drivers.ap.plate] = { _id: 'plate:' + tables.drivers.ap.plate }
  await assert.rejects(review(owner), /黑名单/)
  tables.blacklist = {}
  await assert.rejects(review(north, { areaId: '' }), outside)
  assert.equal(tables.drivers.ap.status, 'pending')
  db.afterCommit = () => undefined
  await review(owner)
  assert.equal(tables.drivers.ap.areaId, 'n')
  pending()
  await review(owner, { areaId: '' })
  assert.equal(tables.drivers.ap.areaId, '')
})

test('staff of a city or of its key area can both work on a call there', () => {
  const { inScope } = require('../backend/cloudfunctions/admin/core/operations')
  for (const scope of [[], ['city'], ['station']]) inScope({ scope }, 'city', 'station')
  assert.throws(() => inScope({ scope: ['other'] }, 'city', 'station'), outside)
  assert.throws(() => inScope({ scope: ['station'] }, 'city'), outside)
})

test('a role limited to one area moderates only the posts of its own drivers', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  tables.areas = { n: { _id: 'n', name: '北区' }, s: { _id: 's', name: '南区' } }
  tables.drivers = {
    dn: { _id: 'dn', name: '北师傅', plate: 'N', areaId: 'n', status: 'active' },
    ds: { _id: 'ds', name: '南师傅', plate: 'S', areaId: 's', status: 'active' },
  }
  const post = (id, extra) => ({ _id: id, content: id, status: 'pending', createdAt: 1, ...extra })
  tables.feedPosts = {
    north: post('north', { kind: 'driver', driverId: 'dn' }),
    south: post('south', { kind: 'driver', driverId: 'ds' }),
    notice: post('notice', { kind: 'staff', status: 'published' }),
  }
  tables.staffRoles.local = { _id: 'local', name: '北区', permissions: ['announcements'], scope: ['n'] }
  const local = await account(tables, 'l', 'local')
  const owner = await account(tables, 'o', 'owner')
  const ask = (auth, action, input = {}) => handleAdmin(db, auth, { action, ...input })
  const ids = async (auth) => (await ask(auth, 'feedPosts')).items.map((r) => r._id).sort()
  assert.deepEqual(await ids(local), ['north'])
  assert.deepEqual(await ids(owner), ['north', 'south'])
  assert.equal((await ask(local, 'pendingCount', { includeIds: true })).posts, 1)
  const denied = { status: 403 }
  await assert.rejects(ask(local, 'saveFeedPost', { content: '全城' }), denied)
  await assert.rejects(ask(local, 'saveFeedPost', { id: 'south', decision: 'approve' }), denied)
  await assert.rejects(ask(local, 'saveFeedPost', { id: 'notice', decision: 'remove' }), denied)
  await ask(local, 'saveFeedPost', { id: 'north', decision: 'approve' })
  assert.equal(tables.feedPosts.north.status, 'published')
  await ask(owner, 'saveFeedPost', { id: 'south', decision: 'approve' })
})

test('a new role cannot replace an existing one', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  const owner = await account(tables, 'o', 'owner')
  const save = (id, extra = {}) =>
    handleAdmin(db, owner, {
      action: 'saveRole',
      id,
      name: '夜班',
      permissions: ['dashboard'],
      scope: [],
      ...extra,
    })
  await save('night', { create: true })
  await assert.rejects(save('night', { create: true }), { message: '角色编号已存在' })
  await assert.rejects(save('support', { create: true }), { message: '角色编号已存在' })
  await save('night')
})

test('only an owner or a holder resets the password of an account that may resolve orders', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  tables.staffRoles.lead = { _id: 'lead', name: '组长', permissions: ['dashboard', 'staff'], scope: [] }
  const lead = await account(tables, 'lead', 'lead')
  const owner = await account(tables, 'o', 'owner')
  await account(tables, 'v', 'viewer', { canResolveOrders: true })
  const reset = (auth) =>
    handleAdmin(db, auth, { action: 'resetPassword', id: 'v', password: 'abcdefgh123', confirmed: true })
  await assert.rejects(reset(lead), { status: 403 })
  await reset(owner)
  tables.admins.v.canResolveOrders = false
  await reset(lead)
})

test('rejected applicants and banned drivers do not keep an area from being removed', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  db.retireAnnouncements = async () => {}
  tables.announcements = {}
  tables.drivers = {
    r: { _id: 'r', status: 'rejected', areaId: 's' },
    b: { _id: 'b', status: 'banned', areaId: 's' },
  }
  const owner = await account(tables, 'o', 'owner')
  const remove = () => handleAdmin(db, owner, { action: 'removeArea', id: 's', confirmed: true })
  const move = (dispatchEnabled) =>
    handleAdmin(db, owner, { action: 'driverRules', id: 'b', dispatchEnabled, areaId: 'n' })
  await assert.rejects(remove(), { message: /仍有司机/ })
  await assert.rejects(move(true), { message: /已封禁/ })
  await move(false)
  await remove()
  assert.equal(tables.areas.s, undefined)
  assert.equal(tables.drivers.r.areaId, '')
})

test('an expired announcement cannot be published again', async (t) => {
  useSecret(t)
  const { db, tables } = fixture()
  tables.announcements = { a: { _id: 'a', title: '通知', active: false, expiresAt: Date.now() - 1 } }
  const owner = await account(tables, 'o', 'owner')
  const toggle = () => handleAdmin(db, owner, { action: 'saveAnnouncement', id: 'a', active: true })
  await assert.rejects(toggle(), { message: /已过截止时间/ })
  tables.announcements.a.expiresAt = null
  await toggle()
  assert.equal(tables.announcements.a.active, true)
})

test('audit entries mask phone numbers but keep record ids and page cursors', () => {
  const { redact } = require('../backend/cloudfunctions/admin/core/operations')
  const id = '0f8fad5b-d9cb-469f-a165-179630069049'
  assert.equal(redact(id), id)
  assert.equal(redact('{"id":"x","createdAt":1766480000123}'), '{"id":"x","createdAt":1766480000123}')
  for (const text of ['电话13812345678', 'phone:13812345678', '+8613812345678', '13812345678，' + id])
    assert.ok(!redact(text).includes('13812345678'), text)
})

test('a call record we fail to store is reported as our failure, not a bad request', async (t) => {
  const { main } = require('../backend/cloudfunctions/admin/index')
  const saved = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  t.after(() => saved !== undefined && (process.env.DATABASE_URL = saved))
  const logged = t.mock.method(console, 'error', () => {})
  const post = (body) => main({ path: '/api/call-record', httpMethod: 'POST', body })
  assert.equal((await post('{broken')).statusCode, 400)
  assert.equal(logged.mock.callCount(), 0)
  assert.equal((await post('{}')).statusCode, 503)
  assert.match(logged.mock.calls[0].arguments[0], /callrecord\.failed/)
})
