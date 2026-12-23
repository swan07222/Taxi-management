// Regression tests for the dispatch, privacy and operations review fixes in the orders service.
process.env.TERMS_VERSION = 'v1'
process.env.APP_ENV = 'dev'
const test = require('node:test')
const assert = require('node:assert/strict')
const { route, businessError } = require('../backend/cloudfunctions/orders')
const { sweep } = require('../backend/cloudfunctions/orders/maintenance')
const { distance } = require('../backend/cloudfunctions/orders/shared/dispatch')
const { cancelFault, stats } = require('../backend/cloudfunctions/orders/shared/quality')
const { notify } = require('../backend/cloudfunctions/orders/notify/integrations')
const assign = require('../backend/cloudfunctions/orders/booking/assign')
const privacy = require('../backend/cloudfunctions/orders/safety/privacy')

const pickup = { name: '广场', latitude: 42.9, longitude: 129.5 }
const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
const expiry = { license: nextYear, vehicleLicense: nextYear, permit: nextYear, insurance: nextYear }
const photos = {
  idCard: 'cloud://env/papers/id.jpg',
  license: 'cloud://env/papers/license.jpg',
  vehicleLicense: 'cloud://env/papers/vl.jpg',
  vehiclePhoto: 'cloud://env/papers/car.jpg',
  face: 'cloud://env/papers/face.jpg',
}

// In-memory store. `set` keeps columns it is not given, like the PostgreSQL upsert.
function fixture() {
  const tables = {
    users: {},
    drivers: {},
    driverPresence: {},
    orders: {},
    offers: {},
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    declines: {},
    driverBlocks: {},
    alerts: {},
    areas: {},
    dictionary: {},
    smsPhones: {},
    smsCodes: {},
    feedback: {},
    ratings: {},
    tickets: {},
    uploads: {},
    retiredBindings: {},
    deletionLog: {},
  }
  const calls = { candidates: [] }
  let queue = Promise.resolve()
  const matches = (row, query) =>
    typeof query === 'function'
      ? query(row)
      : Object.entries(query).every(([k, v]) => (typeof v === 'function' ? v(row[k]) : row[k] === v))
  const db = {
    point: ({ longitude, latitude }) => ({ longitude, latitude }),
    command: {
      in: (values) => (y) => values.includes(y),
      lte: (x) => (y) => y <= x,
      lt: (x) => (y) => y < x,
      gte: (x) => (y) => y >= x,
      gt: (x) => (y) => y > x,
    },
    // One transaction at a time, like row locks on the same order.
    runTransaction(fn) {
      const run = queue.then(() => fn(db))
      queue = run.catch(() => {})
      return run
    },
    read: async (t, id) => structuredClone(tables[t][id] ?? null),
    update: async (t, id, values) => {
      if (!tables[t][id]) throw Error('Missing row in ' + t)
      Object.assign(tables[t][id], structuredClone(values))
    },
    set: async (t, id, values) => {
      tables[t][id] = { ...(tables[t][id] || {}), ...structuredClone(values), _id: id }
    },
    remove: async (t, id) => {
      delete tables[t][id]
    },
    insert: async (t, values) => {
      const id = t + Object.keys(tables[t]).length
      await db.set(t, id, values)
      return id
    },
    eraseDriverSos: async () => {},
    eraseDriverPosts: async () => {},
    async recordDeletion(uid, at) {
      await db.set('deletionLog', uid, {
        requestedAt: Math.max(at, tables.deletionLog[uid]?.requestedAt || 0),
      })
    },
    async detachUploads(uid) {
      const files = Object.keys(tables.uploads).filter((id) => tables.uploads[id].owner === uid)
      for (const id of files) Object.assign(tables.uploads[id], { owner: null, deleting: true })
      return files
    },
    anonymize: async () => {},
    add: async (t, id, values) => {
      tables[t] ||= {}
      if (tables[t][id]) return false
      tables[t][id] = { ...values, _id: id }
      return true
    },
    count: async (t, q) => Object.values(tables[t]).filter((r) => matches(r, q)).length,
    find: async (t, q, { limit = 20, fields } = {}) =>
      Object.values(tables[t])
        .filter((r) => matches(r, q))
        .slice(0, limit ?? undefined)
        .map((r) => (fields ? Object.fromEntries(fields.map((k) => [k, r[k]])) : structuredClone(r))),
    // Mirrors the SQL in backend/common/postgres/dispatch.cjs.
    async candidates(point, radius, cutoff, exclude, uid, now, areaId) {
      calls.candidates.push({ exclude, now })
      return Object.values(tables.drivers)
        .filter((d) => {
          const p = tables.driverPresence[d._id]
          const busy = Object.values(tables.orders).some(
            (o) => o.status === 'pending' && o.assignedTo === d._id && o.assignedUntil > now,
          )
          return (
            p?.online &&
            d.online &&
            (!areaId || !d.areaId || areaId === d.areaId) &&
            !d.paused &&
            d.status === 'active' &&
            d.dispatchEnabled !== false &&
            !d.activeOrderId &&
            p.lastSeenAt >= cutoff &&
            d.boundOpenid !== uid &&
            !exclude.includes(d._id) &&
            !busy &&
            distance(point, { ...p.location, name: '' }) <= radius
          )
        })
        .map((d) => ({
          _id: d._id,
          score: 100,
          areaId: d.areaId || '',
          since: 0,
          meters: distance(point, { ...tables.driverPresence[d._id].location, name: '' }),
        }))
        .sort((a, b) => a.meters - b.meters)
        .slice(0, 50)
    },
    async nearby(availability, point, radius, cutoff, uid, driverId, assignedOnly, areaId, mode) {
      return Object.values(tables.orders)
        .filter(
          (o) =>
            o.status === 'pending' &&
            o.expiresAt > cutoff &&
            o.passengerOpenid !== uid &&
            (!areaId || !o.areaId || areaId === o.areaId) &&
            (assignedOnly || (tables.areas[o.areaId]?.dispatch?.mode || mode) === 'assign'
              ? o.assignedTo === driverId && o.assignedUntil > cutoff
              : !o.assignedTo || o.assignedTo === driverId || o.assignedUntil <= cutoff) &&
            !tables.declines[o._id + ':' + driverId],
        )
        .map((o) => ({ ...structuredClone(o), meters: distance(point, { ...o.pickup, name: '' }) }))
        .filter((o) => o.meters <= radius)
        .slice(0, 50)
    },
  }
  const user = (id, extra = {}) => {
    tables.users[id] = {
      _id: id,
      status: 'active',
      role: 'passenger',
      phone: '1380000000' + id.length,
      termsVersion: 'v1',
      acceptedAt: 1,
      createdAt: 1,
      ...extra,
    }
  }
  const driver = (uid, id, extra = {}) => {
    const phone = '1390000' + String(Object.keys(tables.drivers).length).padStart(4, '0')
    user(uid, { role: 'driver', driverId: id, phone })
    tables.drivers[id] = {
      _id: id,
      boundOpenid: uid,
      phone,
      name: '王师傅',
      plate: '吉H12345',
      vehicleModel: '捷达',
      status: 'active',
      online: true,
      paused: false,
      expiry,
      createdAt: 1,
      ...extra,
    }
    tables.driverPresence[id] = {
      _id: id,
      online: true,
      status: 'active',
      lastSeenAt: Date.now(),
      location: { longitude: pickup.longitude, latitude: pickup.latitude },
      activeOrderId: '',
    }
  }
  const order = (id, extra = {}) => {
    tables.orders[id] = {
      _id: id,
      passengerOpenid: 'p',
      passengerPhone: '13800000001',
      pickup: { longitude: pickup.longitude, latitude: pickup.latitude },
      pickupAddress: pickup.name,
      status: 'pending',
      driverId: '',
      createdAt: Date.now(),
      expiresAt: Date.now() + 300000,
      ...extra,
    }
    return tables.orders[id]
  }
  const call = (uid, action, fields = {}, wechat = {}) =>
    route(db, uid, { action, agreed: true, termsVersion: 'v1', ...fields }, wechat)
  return { tables, db, calls, user, driver, order, call }
}
function quiet(t, ...methods) {
  const logged = []
  for (const m of methods) t.mock.method(console, m, (line) => logged.push(String(line)))
  return logged
}

test('1. deleting a driver erases papers, pending changes and profile, and deletes the files', async (t) => {
  const logged = quiet(t, 'warn', 'error')
  const { tables, call, driver } = fixture()
  driver('d', 'dr1', {
    photos,
    changes: { plate: '吉H99999', photos: { vehiclePhoto: 'cloud://env/papers/new-car.jpg' } },
    changedAt: 5,
    changeReason: 'x',
    faceCheck: { passed: true, by: 'a' },
    seats: 5,
    avatar: 'cloud://env/avatar/d.jpg',
    tags: ['熟悉路线'],
    stats: { completed: 3 },
    areaId: 'area1',
    online: false,
  })
  for (const id of [...Object.values(photos), 'cloud://env/papers/new-car.jpg', 'cloud://env/avatar/d.jpg'])
    tables.uploads[id] = { owner: 'd' }
  delete tables.driverPresence.dr1
  Object.assign(tables.users.d, { nickname: '老王', stats: { orders: 2 } })
  const removed = []
  const storage = {
    deleteFile: async ({ fileList }) => {
      removed.push(...fileList)
      return { fileList: fileList.map((fileID) => ({ fileID, status: 0 })) }
    },
  }
  await call('d', 'deleteAccount', {}, storage)
  const row = tables.drivers.dr1
  for (const key of ['photos', 'changes', 'faceCheck', 'expiry', 'seats', 'avatar', 'tags', 'stats'])
    assert.equal(row[key], null, key)
  assert.equal(row.areaId, '')
  assert.equal(row.status, 'deleted')
  assert.equal(row.boundOpenid, '')
  assert.equal(tables.users.d, undefined)
  assert.deepEqual(
    removed.sort(),
    [...Object.values(photos), 'cloud://env/papers/new-car.jpg', 'cloud://env/avatar/d.jpg'].sort(),
  )
  // The queue survives outages without exposing raw IDs in logs.
  for (const id of Object.values(photos)) tables.uploads[id] = { owner: 'e' }
  driver('e', 'dr2', { photos, online: false })
  await call('e', 'deleteAccount')
  assert.equal(tables.uploads[photos.face].deleting, true)
  assert.ok(!logged.some((line) => line.includes(photos.face)))
})

test('1. a deleted blocked account keeps only its restriction markers', async () => {
  const { tables, db, user } = fixture()
  user('b', { status: 'blocked', nickname: '某人', stats: { orders: 9 }, flagged: true })
  const { deleteAccount } = require('../backend/cloudfunctions/orders/account/deletion')
  await deleteAccount(db, 'b')
  const row = tables.users.b
  assert.equal(row.status, 'blocked')
  assert.equal(row.flagged, true)
  assert.equal(row.nickname, null)
  assert.equal(row.stats, null)
  assert.equal(row.phone, '')
})

test('2. nearby follows each call’s own area dispatch mode', async () => {
  const { tables, call, driver, order } = fixture()
  driver('d', 'dr1')
  tables.areas.assignArea = { _id: 'assignArea', enabled: true, dispatch: { mode: 'assign' } }
  order('grabCall')
  order('assignOpen', { areaId: 'assignArea' })
  order('assignMine', { areaId: 'assignArea', assignedTo: 'dr1', assignedUntil: Date.now() + 20000 })
  let ids = (await call('d', 'nearby', { location: pickup })).map((o) => o.id).sort()
  assert.deepEqual(ids, ['assignMine', 'grabCall'])
  // Global assignment mode with a grab-mode area: that area's open calls show; the rest do not.
  tables.settings.default.dispatch = {
    mode: 'assign',
    assignSeconds: 20,
    weights: { distance: 1, score: 0, idle: 0 },
  }
  tables.areas.grabArea = { _id: 'grabArea', enabled: true, dispatch: { mode: 'grab' } }
  order('grabAreaCall', { areaId: 'grabArea' })
  ids = (await call('d', 'nearby', { location: pickup })).map((o) => o.id).sort()
  assert.deepEqual(ids, ['assignMine', 'grabAreaCall'])
})

const assignRules = { mode: 'assign', assignSeconds: 20, weights: { distance: 1, score: 0, idle: 0 } }

test('a new offer alerts its driver once, after the handoff commits', async (t) => {
  quiet(t, 'info')
  for (const [key, value] of Object.entries({
    DRIVER_TEMPLATE_ID: 'test',
    DRIVER_TEMPLATE_FIELD: 'thing1',
  })) {
    const original = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
  }
  for (const action of ['decline', 'pause', 'duty', 'get', 'timeout', 'retry']) {
    const { tables, db, user, driver, order, call } = fixture()
    tables.settings.default.dispatch = assignRules
    user('p')
    if (action !== 'retry') driver('d1', 'dr1')
    driver('d2', 'dr2')
    const expired = action === 'get' || action === 'timeout'
    const row = order('o1', {
      assignedTo: action === 'retry' ? '' : 'dr1',
      assignedUntil: action === 'retry' ? null : Date.now() + (expired ? -1 : 20000),
      assignTried: ['dr1'],
      alertsChecked: true,
    })
    const claims = []
    const sent = []
    const wechat = { openapi: { subscribeMessage: { send: async ({ touser }) => sent.push(touser) } } }
    const run = db.runTransaction
    let committed = false
    db.runTransaction = async (work, options) => {
      const result = await run((tx) => work({ ...tx, readOnly: !!options?.readOnly }))
      committed = !options?.readOnly
      return result
    }
    db.claimAlerts = async (id, now, assignment) => {
      claims.push({ id, assignment, committed, checked: row.alertsChecked })
      row.alertsChecked = true
      return [{ recipient: 'd2' }]
    }
    if (action === 'timeout' || action === 'retry') {
      db.staleAssignments = async () => (expired ? ['o1'] : [])
      db.unassignedCalls = async () => (expired ? [] : ['o1'])
      await assign.sweepAssignments(db, wechat)
    } else if (action === 'get') {
      await call('p', 'get', { id: 'o1' }, wechat)
    } else if (action === 'decline') {
      for (let i = 0; i < 2; i++) await call('d1', action, { id: 'o1', reason: '距离太远' }, wechat)
    } else {
      await call('d1', action, action === 'pause' ? { paused: true } : { online: false }, wechat)
    }
    assert.equal(row.assignedTo, 'dr2', action)
    assert.deepEqual(
      claims,
      [
        {
          id: 'o1',
          committed: true,
          checked: false,
          assignment: { driverId: 'dr2', assignedUntil: row.assignedUntil },
        },
      ],
      action,
    )
    assert.deepEqual(sent, ['d2'], action)
  }
})

test('one area query prices a full offer page and preserves an extra assigned call', async (t) => {
  const { tables, db, driver, order, call } = fixture()
  driver('mine', 'd')
  for (let i = 0; i < 50; i++) {
    const areaId = 'area' + i
    if (i !== 49) tables.areas[areaId] = { _id: areaId, enabled: false, fare: { base: 900 + i } }
    order('call' + i, { areaId, estimateMeters: 1000, createdAt: Date.parse('2026-01-01T12:00:00+08:00') })
  }
  tables.areas.area0.dispatch = { mode: 'grab', assignSeconds: 35 }
  order('assigned', { areaId: 'area0', assignedTo: 'd', assignedUntil: Date.now() + 60000 })
  const read = t.mock.method(db, 'read')
  const find = t.mock.method(db, 'find')
  const offers = await call('mine', 'nearby', { location: pickup })
  assert.equal(offers.length, 51)
  assert.equal(offers[0].id, 'assigned')
  assert.equal(offers[0].answerSeconds, 35)
  assert.equal(offers[1].estimate.fare, 972)
  assert.equal(offers[49].estimate.fare, 1020)
  assert.equal(offers[50].estimate.fare, 872)
  const lookups = [...read.mock.calls, ...find.mock.calls].filter((c) => c.arguments[0] === 'areas')
  assert.equal(lookups.length, 1)
})

test('dispatch and open orders pass area and global mode before the 50 row limit', async () => {
  const { tables, db, driver, order, call } = fixture()
  tables.settings.default.dispatch = assignRules
  tables.areas.a = { _id: 'a', dispatch: { mode: 'grab' } }
  for (let i = 0; i < 50; i++) {
    driver('d' + i, 'other' + i, { areaId: 'b' })
    order('other' + i, { areaId: 'b' })
  }
  driver('mine', 'eligible', { areaId: 'a' })
  const eligible = order('target', { areaId: 'a' })
  const current = { ...eligible, id: 'target', pickup, passenger: 'p' }
  const visible = async () => (await call('mine', 'nearby', { location: pickup })).map((row) => row.id)
  assert.deepEqual(await visible(), ['target'])
  tables.drivers.eligible.areaId = ''
  assert.deepEqual(await visible(), ['target'])
  tables.drivers.eligible.areaId = 'a'
  assert.equal(
    await assign.assignNext(db, current, tables.settings.default, assignRules, Date.now()),
    'eligible',
  )
  tables.drivers.eligible.areaId = ''
  tables.settings.default.dispatch = { ...assignRules, mode: 'grab' }
  const all = await visible()
  assert.equal(all.length, 51)
  assert.equal(all.filter((id) => id === 'target').length, 1)
  tables.orders.other0.assignedTo = 'eligible'
  tables.orders.other0.assignedUntil = Date.now() + 20000
  assert.equal((await visible()).filter((id) => id === 'other0').length, 1)
})

test('3. a driver holding a live offer is not offered a second call', async () => {
  const { tables, db, driver, order, calls } = fixture()
  tables.settings.default.dispatch = assignRules
  driver('d1', 'dr1')
  const settings = tables.settings.default
  const first = order('o1')
  const now = Date.now()
  await assign.assignNext(db, { ...first, id: 'o1', pickup, passenger: 'p' }, settings, assignRules, now)
  assert.equal(tables.orders.o1.assignedTo, 'dr1')
  const second = order('o2', { passengerOpenid: 'p2' })
  const got = await assign.assignNext(
    db,
    { ...second, id: 'o2', pickup, passenger: 'p2' },
    settings,
    assignRules,
    now,
  )
  assert.equal(got, '')
  assert.equal(calls.candidates.at(-1).now, now)
  assert.equal(tables.orders.o2.assignCheckedAt, now)
})

test('3. a lapsed offer is not a miss when the driver was busy with another trip', async () => {
  const { tables, db, driver, order } = fixture()
  tables.settings.default.dispatch = assignRules
  driver('d1', 'dr1', { activeOrderId: 'other' })
  driver('d2', 'dr2', { stats: {} })
  const now = Date.now()
  const o = order('o1', { assignedTo: 'dr1', assignedUntil: now - 1, assignTried: ['dr1'] })
  await assign.passOn(db, { ...o, id: 'o1', pickup, passenger: 'p' }, now)
  assert.equal(stats(tables.drivers.dr1.stats).missed, 0)
  assert.equal(tables.orders.o1.assignedTo, 'dr2')
  // dr2 lets it lapse while free: that is a miss.
  tables.orders.o1.assignedUntil = now - 1
  await assign.passOn(db, { ...tables.orders.o1, id: 'o1', pickup, passenger: 'p' }, now)
  assert.equal(stats(tables.drivers.dr2.stats).missed, 1)
})

test('3. a lapsed offer is released once the area has switched to grab mode', async () => {
  const { tables, db, driver, order } = fixture()
  tables.settings.default.dispatch = { ...assignRules, mode: 'grab' }
  driver('d1', 'dr1', { stats: {} })
  const now = Date.now()
  const o = order('o1', { assignedTo: 'dr1', assignedUntil: now - 1, assignTried: ['dr1'] })
  await assign.passOn(db, { ...o, id: 'o1', pickup, passenger: 'p' }, now)
  // The call is open to every driver again, and the lapse is counted once, not on every pass.
  assert.equal(tables.orders.o1.assignedTo, '')
  assert.equal(tables.orders.o1.assignedUntil, null)
  assert.equal(await assign.passOn(db, { ...tables.orders.o1, id: 'o1', pickup, passenger: 'p' }, now), false)
  assert.equal(stats(tables.drivers.dr1.stats).missed, 1)
})

test('3. a driver who goes off duty hands back a live offer without a miss', async () => {
  const { tables, db, driver, order } = fixture()
  tables.settings.default.dispatch = assignRules
  driver('d1', 'dr1', { stats: {} })
  const now = Date.now()
  order('o1', { assignedTo: 'dr1', assignedUntil: now + 20000, assignTried: ['dr1'] })
  await assign.release(db, 'dr1', now)
  assert.equal(tables.orders.o1.assignedTo, '')
  assert.equal(stats(tables.drivers.dr1.stats).missed, 0)
})

test('3. unassigned retries are throttled and a missed driver is offered again after a cooldown', async () => {
  const { tables, db, driver, order, calls } = fixture()
  tables.settings.default.dispatch = assignRules
  driver('d1', 'dr1')
  tables.declines['o1:dr9'] = { orderId: 'o1', driverId: 'dr9' }
  const now = Date.now()
  const o = order('o1', { assignedTo: 'dr1', assignedUntil: now - 1, assignTried: ['dr1', 'dr9'] })
  await assign.passOn(db, { ...o, id: 'o1', pickup, passenger: 'p' }, now)
  // The only nearby driver just missed it: they cool down for this pass.
  assert.equal(tables.orders.o1.assignedTo, '')
  assert.deepEqual(tables.orders.o1.assignTried, ['dr9'])
  const before = calls.candidates.length
  const row = () => ({ ...tables.orders.o1, id: 'o1', pickup, passenger: 'p' })
  assert.equal(await assign.retryUnassigned(db, row(), now + 1000), false)
  assert.equal(calls.candidates.length, before)
  assert.equal(await assign.retryUnassigned(db, row(), now + assign.retryMs), true)
  assert.equal(tables.orders.o1.assignedTo, 'dr1')
  // A driver who declined is never offered the call again.
  assert.ok(!calls.candidates.at(-1).exclude.includes('dr1'))
  assert.ok(calls.candidates.at(-1).exclude.includes('dr9'))
})

test('3. passenger polling does not search on every request', async () => {
  const { tables, call, user, order, calls } = fixture()
  tables.settings.default.dispatch = assignRules
  user('p')
  order('o1', { assignCheckedAt: Date.now() })
  tables.users.p.activeOrderId = 'o1'
  await call('p', 'get', { id: 'o1' })
  assert.equal(calls.candidates.length, 0)
  tables.orders.o1.assignCheckedAt = Date.now() - assign.retryMs
  await call('p', 'get', { id: 'o1' })
  assert.equal(calls.candidates.length, 1)
})

test('4. a driver cannot blame the passenger without arrival, waiting and a call attempt', () => {
  const base = { cancelBy: 'driver', reason: '无法联系乘客', acceptedAt: 0, cancelledAt: 10 * 60000 }
  assert.equal(cancelFault(base), 'driver')
  assert.equal(cancelFault({ ...base, arrivedAt: 8 * 60000 }), 'driver')
  const waited = { ...base, arrivedAt: 5 * 60000 }
  assert.equal(cancelFault(waited), 'driver')
  assert.equal(cancelFault({ ...waited, contacts: [{ by: 'driver', at: 4 * 60000 }] }), 'driver')
  assert.equal(cancelFault({ ...waited, contacts: [{ by: 'passenger', at: 6 * 60000 }] }), 'driver')
  assert.equal(cancelFault({ ...waited, contacts: [{ by: 'driver', at: 6 * 60000 }] }), 'passenger')
  assert.equal(cancelFault({ ...waited, contacts: [{ by: 'driver', at: 6 * 60000 }] }, 6), 'driver')
  assert.equal(cancelFault({ ...base, reason: '乘客要求取消' }), 'none')
  assert.equal(cancelFault({ ...base, reason: '车辆故障' }), 'driver')
})

test('4. every driver cancellation counts toward the daily alert; only fault lowers the score', async () => {
  const { tables, call, driver, user, order } = fixture()
  driver('d', 'dr1')
  for (let i = 0; i < 3; i++) {
    const uid = 'p' + i
    user(uid)
    order('o' + i, {
      passengerOpenid: uid,
      status: 'accepted',
      driverId: 'dr1',
      acceptedAt: Date.now() - 60000,
    })
    tables.users[uid].activeOrderId = 'o' + i
    tables.drivers.dr1.activeOrderId = 'o' + i
    tables.driverPresence.dr1.activeOrderId = 'o' + i
    await call('d', 'cancel', { id: 'o' + i, reason: i === 2 ? '无法联系乘客' : '乘客要求取消' })
  }
  assert.deepEqual(
    Object.values(tables.orders).map((o) => o.fault),
    ['none', 'none', 'driver'],
  )
  const s = stats(tables.drivers.dr1.stats)
  assert.equal(s.driverCancels.length, 3)
  assert.equal(s.cancels.length, 1)
  // The third cancel of the day raises the daily alert; the second 乘客要求取消 of the day is
  // flagged on its own, since that reason carries no fault and could hide refusals.
  const alerts = Object.values(tables.alerts).filter((a) => a.kind === 'frequentCancel')
  assert.equal(alerts.length, 2)
  assert.ok(alerts.every((a) => a.driverId === 'dr1'))
  assert.equal(alerts.filter((a) => a.detail.includes('乘客要求取消')).length, 1)
})

test('5. the acceptance message never carries the driver’s own number', async () => {
  process.env.ACCEPT_TEMPLATE_ID = 'tpl'
  process.env.ACCEPT_TEMPLATE_FIELDS = JSON.stringify({ thing1: 'name', phone_number2: 'phone' })
  try {
    const sent = []
    const cloud = { openapi: { subscribeMessage: { send: async (m) => sent.push(m) } } }
    const d = { name: '王师傅', plate: '吉H1', phone: '13900000000' }
    const order = { pickupAddress: '广场', passengerOpenid: 'p' }
    await notify(cloud, order, d)
    assert.deepEqual(Object.keys(sent[0].data), ['thing1'])
    await notify(cloud, { ...order, privacyUntil: Date.now() + 60000, privacyNumber: '17000000000' }, d)
    assert.equal(sent[1].data.phone_number2.value, '17000000000')
    assert.ok(!JSON.stringify(sent).includes(d.phone))
  } finally {
    delete process.env.ACCEPT_TEMPLATE_ID
    delete process.env.ACCEPT_TEMPLATE_FIELDS
  }
})

test('5. simultaneous contacts bind one masked number; a failed bind never reveals the real number', async (t) => {
  const { tables, call, driver, user, order } = fixture()
  user('p')
  driver('d', 'dr1')
  order('o1', { status: 'accepted', driverId: 'dr1', acceptedAt: Date.now() })
  // Not configured: the real numbers, as before.
  assert.equal((await call('p', 'contact', { id: 'o1' })).masked, false)
  Object.assign(process.env, { PRIVACY_NUMBER_URL: 'https://example.test/bind', PRIVACY_NUMBER_TOKEN: 't' })
  t.after(() => {
    delete process.env.PRIVACY_NUMBER_URL
    delete process.env.PRIVACY_NUMBER_TOKEN
  })
  let binds = 0
  t.mock.method(privacy, 'bind', async () => {
    binds++
    await new Promise((resolve) => setTimeout(resolve, 30))
    return { number: '17000000000', bindingId: 'b' + binds }
  })
  const both = await Promise.all([call('p', 'contact', { id: 'o1' }), call('d', 'contact', { id: 'o1' })])
  assert.equal(binds, 1)
  assert.deepEqual(
    both.map((r) => r.phone),
    ['17000000000', '17000000000'],
  )
  assert.equal(tables.orders.o1.privacyBinding, 'b1')
  // A second order whose bind fails.
  order('o2', { status: 'accepted', driverId: 'dr1', acceptedAt: Date.now(), passengerOpenid: 'p' })
  privacy.bind.mock.mockImplementation(async () => null)
  await assert.rejects(call('d', 'contact', { id: 'o2' }), { code: 'CONTACT_UNAVAILABLE' })
  assert.equal(tables.orders.o2.privacyBinding, null)
  // The attempt is still recorded as evidence.
  assert.equal(tables.orders.o2.contacts.at(-1).by, 'driver')
})

test('5b. the order view hides real numbers while masked numbers are configured but not yet bound', async (t) => {
  const { tables, call, driver, user, order } = fixture()
  user('p', { activeOrderId: 'o1' })
  driver('d', 'dr1', { activeOrderId: 'o1' })
  order('o1', { status: 'accepted', driverId: 'dr1', acceptedAt: Date.now() })
  const realDriver = tables.drivers.dr1.phone
  // Not configured: the real numbers, as before.
  assert.equal((await call('p', 'get', { id: 'o1' })).driver.phone, realDriver)
  assert.equal((await call('d', 'get', { id: 'o1' })).phone, '13800000001')
  Object.assign(process.env, { PRIVACY_NUMBER_URL: 'https://example.test/bind', PRIVACY_NUMBER_TOKEN: 't' })
  t.after(() => {
    delete process.env.PRIVACY_NUMBER_URL
    delete process.env.PRIVACY_NUMBER_TOKEN
  })
  assert.equal((await call('p', 'get', { id: 'o1' })).driver.phone, '')
  assert.equal((await call('d', 'get', { id: 'o1' })).phone, '')
  tables.orders.o1.privacyUntil = Date.now() + 60000
  tables.orders.o1.privacyNumber = '17000000000'
  assert.equal((await call('p', 'get', { id: 'o1' })).driver.phone, '17000000000')
  assert.equal((await call('d', 'get', { id: 'o1' })).phone, '17000000000')
})

test('6. a due call with a broken reservation still expires and stuck ids are logged', async (t) => {
  const logged = quiet(t, 'warn', 'error')
  const { tables, db, user, order } = fixture()
  user('p', { activeOrderId: 'newer' })
  order('stale', { expiresAt: Date.now() - 1000 })
  order('newer', { expiresAt: Date.now() + 100000 })
  tables.offers.stale = { _id: 'stale' }
  await sweep(db)
  assert.equal(tables.orders.stale.status, 'expired')
  assert.equal(tables.offers.stale, undefined)
  assert.equal(tables.users.p.activeOrderId, 'newer')
  assert.ok(logged.some((line) => line.includes('expiry.repaired') && line.includes('stale')))
  // With the bulk statement: leftovers are expired and whatever remains is named.
  let remaining = 3
  const bulk = {
    ...db,
    find: async (table, q, o) => (table === 'orders' ? [{ _id: 'locked' }] : db.find(table, q, o)),
    expireBatch: async () => 0,
    count: async () => remaining,
    expireLeftovers: async () => {
      remaining = 1
      return ['a', 'b']
    },
  }
  const result = await sweep(bulk)
  assert.equal(result.checked, 2)
  assert.equal(result.remaining, 1)
  assert.ok(logged.some((line) => line.includes('expiry.stuck') && line.includes('locked')))
})

test('7. unique violations behind business rules become STATE_CHANGED', async () => {
  const unique = (constraint) => Object.assign(Error('duplicate key'), { code: '23505', constraint })
  assert.equal(businessError(unique('one_complaint')).code, 'STATE_CHANGED')
  assert.equal(businessError(unique('one_complaint')).business, true)
  assert.equal(businessError(unique('one_passenger_booking')).code, 'STATE_CHANGED')
  assert.equal(businessError(unique('users_phone')).code, 'STATE_CHANGED')
  const other = unique('some_other_index')
  assert.equal(businessError(other), other)
  const db = {
    runTransaction: async () => {
      throw unique('one_passenger_booking')
    },
  }
  await assert.rejects(route(db, 'p', { action: 'create', requestId: 'request-1', pickup }), {
    code: 'STATE_CHANGED',
    business: true,
  })
})

test('8. the consistency check treats riding trips as active', () => {
  const sql = require('node:fs').readFileSync('backend/database/check_dispatch.sql', 'utf8')
  assert.match(sql, /status IN \('pending','accepted','arrived','riding'\)/)
  assert.match(sql, /a\.status IN \('accepted','arrived','riding'\)/)
})

test('one SOS survives retries, a claim and an out-of-order location update', async () => {
  const { tables, call, user } = fixture()
  user('p')
  user('q')
  const input = { incidentId: 'unique-1234' }
  const send = (fields = {}) => call('p', 'sos', { ...input, ...fields })
  await Promise.all([send(), send()])
  const list = () => Object.values(tables.alerts)
  assert.equal(list().length, 1)
  const [row] = list()
  Object.assign(row, { responseState: 'claimed', handledBy: 'staff', respondedAt: 10 })
  await send({ freshFix: true, location: pickup })
  await send({ freshFix: true, location: { ...pickup, longitude: 0 } })
  await send()
  assert.equal(row.location.longitude, pickup.longitude)
  assert.equal(row.locationVersion, 2)
  assert.equal(row.handledBy, 'staff')
  assert.equal(row.respondedAt, 10)
  assert.equal(row.responseState, 'claimed')
  assert.doesNotMatch(JSON.stringify(row.detail), /129|广场/)
  await call('q', 'sos', input)
  await send({ incidentId: 'unique-1235' })
  assert.equal(list().length, 3)
  list()[2].handled = true
  await send({ incidentId: 'unique-1235', freshFix: true, location: pickup })
  assert.ok(!list()[2].location)
  await send({ incidentId: 'unique-1236', freshFix: true, location: pickup })
  await send({ incidentId: 'unique-1236', location: { ...pickup, longitude: 0 } })
  assert.equal(list().length, 4)
  assert.equal(list()[3].location.longitude, pickup.longitude)
  await assert.rejects(send({ incidentId: '' }), { code: 'INVALID' })
})

test('passenger SOS without an order reaches the open alerts queue', async () => {
  const { tables, call, user } = fixture()
  user('p')
  assert.deepEqual(await call('p', 'sos', {}), { received: true, reporter: 'passenger' })
  const [alert] = Object.values(tables.alerts)
  assert.equal(alert.kind, 'sos')
  assert.equal(alert.handled, false)
  assert.equal(alert.orderId, '')
  assert.equal(alert.passengerOpenid, 'p')
})

test('9. the assigned driver of an open trip raises SOS as the reporter', async () => {
  const { tables, call, driver, user, order } = fixture()
  user('p')
  driver('d', 'dr1')
  driver('x', 'dr2')
  order('o1', { status: 'riding', driverId: 'dr1', acceptedAt: 1, boardedAt: 2, areaId: 'north' })
  tables.drivers.dr2.areaId = 'south'
  const location = { ...pickup, name: '当前位置' }
  assert.deepEqual(await call('d', 'sos', { id: 'o1', location }), { received: true, reporter: 'driver' })
  const [alert] = Object.values(tables.alerts)
  assert.equal(alert.kind, 'sos')
  assert.equal(alert.orderId, 'o1')
  assert.equal(alert.driverId, 'dr1')
  assert.equal(alert.passengerOpenid, 'p')
  // Staff filter alerts by area: the order's, else the reporting driver's.
  assert.equal(alert.areaId, 'north')
  assert.equal(alert.detail, '司机发起紧急求助')
  assert.deepEqual(alert.location, { longitude: pickup.longitude, latitude: pickup.latitude })
  // Another driver cannot attach their alert to this trip.
  await call('x', 'sos', { id: 'o1' })
  const other = Object.values(tables.alerts)[1]
  assert.equal(other.orderId, '')
  assert.equal(other.driverId, 'dr2')
  assert.equal(other.areaId, 'south')
  assert.match(other.detail, /^司机/)
  // After the trip ends the driver's alert no longer names it.
  tables.orders.o1.status = 'completed'
  await call('d', 'sos', { id: 'o1' })
  assert.equal(Object.values(tables.alerts)[2].orderId, '')
  // The passenger still reports from their own order.
  assert.deepEqual(await call('p', 'sos', { id: 'o1' }), { received: true, reporter: 'passenger' })
  assert.match(Object.values(tables.alerts)[3].detail, /^乘客/)
})

test('7. a failed assignment pass is counted, not only logged', async (t) => {
  quiet(t, 'error')
  const db = {
    staleAssignments: async () => ['a', 'b'],
    runTransaction: async () => {
      throw Object.assign(Error('boom'), { code: '57014' })
    },
  }
  assert.deepEqual(await assign.sweepAssignments(db), { passed: 0, assignFailures: 2 })
})

test('an expired number is renewed and a late replacement response is retired', async (t) => {
  const { tables, call, driver, user, order } = fixture()
  user('p')
  driver('d', 'dr1')
  driver('e', 'dr2')
  order('o', {
    status: 'accepted',
    driverId: 'dr1',
    acceptedAt: Date.now(),
    privacyNumber: 'old',
    privacyUntil: Date.now() - 1,
    privacyBinding: 'expired',
  })
  t.mock.method(privacy, 'configured', () => true)
  const mock = t.mock.method(privacy, 'bind', async () => ({ number: '17000000000', bindingId: 'new' }))
  assert.equal((await call('p', 'contact', { id: 'o' })).phone, '17000000000')
  tables.orders.o.privacyUntil = Date.now() - 1
  mock.mock.mockImplementation(async () => {
    Object.assign(tables.orders.o, { driverId: 'dr2', redispatches: 1, privacyBinding: null })
    return { number: '17000000001', bindingId: 'abandoned' }
  })
  await assert.rejects(call('p', 'contact', { id: 'o' }), { code: 'STATE_CHANGED' })
  assert.ok(tables.retiredBindings.abandoned.expiresAt > Date.now())
  assert.equal(tables.orders.o.privacyBinding, null)
})

test('masked-number revocation retries a transient failure and skips expired bindings', async (t) => {
  const { db, tables } = fixture()
  const now = Date.now()
  Object.assign(process.env, {
    PRIVACY_REVOKE_URL: 'https://example.test/revoke',
    PRIVACY_NUMBER_TOKEN: 'token',
  })
  t.after(() => {
    delete process.env.PRIVACY_REVOKE_URL
    delete process.env.PRIVACY_NUMBER_TOKEN
  })
  await db.add('retiredBindings', 'old', { retryAt: 0, expiresAt: now - 1 })
  await db.add('retiredBindings', 'new', { retryAt: 0, expiresAt: now + 120000 })
  const sent = []
  t.mock.method(global, 'fetch', async (url, { body }) => {
    sent.push(JSON.parse(body).bindingId)
    return { ok: sent.length === 2 }
  })
  assert.equal(await privacy.drainBindings(db, now), 1)
  assert.deepEqual(Object.keys(tables.retiredBindings), ['new'])
  assert.equal(await privacy.drainBindings(db, now + 61000), 0)
  assert.deepEqual(sent, ['new', 'new'])
  assert.deepEqual(tables.retiredBindings, {})
})

const square = (size) => [
  [129.5 - size, 42.9 - size],
  [129.5 + size, 42.9 - size],
  [129.5 + size, 42.9 + size],
  [129.5 - size, 42.9 + size],
]
test('a key area inside a city keeps the city’s drivers and layers its rules over the city’s', async () => {
  const { tables, driver, order, user, call } = fixture()
  const fare = (base) => ({ base })
  tables.areas.city = { _id: 'city', enabled: true, kind: 'city', polygon: square(0.2), fare: fare(900) }
  tables.areas.station = {
    _id: 'station',
    enabled: true,
    kind: 'key',
    polygon: square(0.01),
    fare: { perKm: 333 },
  }
  user('p')
  const booked = await call('p', 'create', { requestId: 'key-area', pickup })
  const row = tables.orders[booked.id]
  assert.deepEqual([row.areaId, row.zoneId], ['city', 'station'])
  assert.deepEqual([row.fareRule.base, row.fareRule.perKm], [900, 333])
  driver('c', 'cityDriver', { areaId: 'city' })
  driver('k', 'stationDriver', { areaId: 'station' })
  driver('o', 'otherDriver', { areaId: 'elsewhere' })
  order('late', { areaId: 'city', zoneId: 'station' })
  await assert.rejects(call('o', 'accept', { id: 'late', location: pickup }), { code: 'OUT_OF_RANGE' })
  await call('c', 'accept', { id: 'late', location: pickup })
  await call('k', 'accept', { id: booked.id, location: pickup })
  assert.equal(tables.orders.late.driverId, 'cityDriver')
  assert.equal(tables.orders[booked.id].driverId, 'stationDriver')
})

test('applying again without papers keeps those on file, and a banned plate is refused as a change', async () => {
  const { tables, call, user, driver } = fixture()
  tables.blacklist = { 'plate:吉H99999': { _id: 'plate:吉H99999' } }
  user('a')
  const form = { name: '王师傅', plate: '吉H12345', model: '捷达', seats: 5 }
  await call('a', 'apply', form)
  const id = tables.users.a.applicationId
  Object.assign(tables.drivers[id], { status: 'rejected', photos, expiry })
  for (const [kind, file] of Object.entries(photos)) tables.uploads[file] = { _id: file, owner: 'a', kind }
  await call('a', 'apply', { ...form, model: '丰田' })
  assert.equal(tables.drivers[id].status, 'pending')
  assert.equal(tables.drivers[id].vehicleModel, '丰田')
  assert.deepEqual(tables.drivers[id].photos, photos)
  assert.deepEqual(tables.drivers[id].expiry, expiry)
  driver('d', 'dr1')
  await assert.rejects(call('d', 'requestChange', { plate: '吉H99999' }), /该车牌暂不能使用/)
  assert.equal(tables.drivers.dr1.changes, undefined)
})

test('a shift left open overnight starts again, while a short gap or a trip continues it', async () => {
  const minute = 60000
  for (const [gap, activeOrderId, restarts] of [
    [21, '', true],
    [19, '', false],
    [21, 'o1', false],
  ]) {
    const { tables, call, driver, order } = fixture()
    const since = Date.now() - 600 * minute
    driver('d', 'dr1', { onlineSince: since, activeOrderId, fatigueAlertAt: since })
    if (activeOrderId) order('o1', { status: 'accepted', driverId: 'dr1' })
    Object.assign(tables.driverPresence.dr1, { lastSeenAt: Date.now() - gap * minute, activeOrderId })
    await call('d', 'report', { location: pickup })
    assert.equal(tables.drivers.dr1.onlineSince > since, restarts, gap + activeOrderId)
  }
})

test('a finished trip drops its masked number', async () => {
  const { tables, call, driver, order, user } = fixture()
  user('p', { activeOrderId: 'o1' })
  driver('d', 'dr1', { activeOrderId: 'o1' })
  tables.driverPresence.dr1.activeOrderId = 'o1'
  const at = Date.now() - 60000
  const masked = { privacyNumber: '17000000000', privacyBinding: 'b1', privacyUntil: Date.now() + 60000 }
  order('o1', { status: 'riding', driverId: 'dr1', acceptedAt: at, arrivedAt: at, boardedAt: at, ...masked })
  await call('d', 'complete', { id: 'o1', extras: [] })
  const row = tables.orders.o1
  assert.equal(row.status, 'completed')
  assert.deepEqual([row.privacyNumber, row.privacyBinding, row.privacyUntil], [null, null, null])
})

test('a reserved file that was never uploaded does not hold up a deletion', async (t) => {
  quiet(t, 'warn')
  const { tables, db } = fixture()
  const { removeFiles } = require('../backend/cloudfunctions/orders/account/deletion')
  for (const id of ['gone', 'locked']) tables.uploads[id] = { deleting: true }
  const statuses = { gone: -503003, locked: -503002 }
  const storage = {
    deleteFile: async ({ fileList }) => ({
      fileList: fileList.map((fileID) => ({ fileID, status: statuses[fileID] })),
    }),
  }
  assert.equal(await removeFiles(db, storage, ['gone', 'locked']), 1)
  assert.deepEqual(Object.keys(tables.uploads), ['locked'])
})

test('a call assigned by staff alerts its driver on the passenger’s next read or the timer', async (t) => {
  quiet(t, 'info', 'warn')
  const saved = [process.env.DRIVER_TEMPLATE_ID, process.env.DRIVER_TEMPLATE_FIELD]
  process.env.DRIVER_TEMPLATE_ID = 'test'
  process.env.DRIVER_TEMPLATE_FIELD = 'thing1'
  t.after(() => {
    for (const [i, key] of ['DRIVER_TEMPLATE_ID', 'DRIVER_TEMPLATE_FIELD'].entries())
      if (saved[i] === undefined) delete process.env[key]
      else process.env[key] = saved[i]
  })
  const { alertWaiting } = require('../backend/cloudfunctions/orders/notify/notifications')
  for (const path of ['read', 'timer']) {
    const { tables, db, user, driver, order, call } = fixture()
    user('p')
    driver('d', 'dr1')
    order('o1', { assignedTo: 'dr1', assignedUntil: Date.now() + 20000, alertsChecked: false })
    db.claimAlerts = async (id) => {
      if (tables.orders[id].alertsChecked) return []
      tables.orders[id].alertsChecked = true
      return [{ recipient: 'd' }]
    }
    const sent = []
    const wechat = { openapi: { subscribeMessage: { send: async ({ touser }) => sent.push(touser) } } }
    for (let i = 0; i < 2; i++)
      if (path === 'read') assert.equal('alertDue' in (await call('p', 'get', { id: 'o1' }, wechat)), false)
      else await alertWaiting(wechat, db)
    assert.deepEqual(sent, ['d'], path)
  }
})

test('help shows the built-in service number until staff save another', async () => {
  const { tables, user, call } = fixture()
  user('p')
  assert.equal((await call('p', 'help')).hotline, '0433-282111')
  tables.settings.default.hotline = '0433-1234567'
  assert.equal((await call('p', 'help')).hotline, '0433-1234567')
})
