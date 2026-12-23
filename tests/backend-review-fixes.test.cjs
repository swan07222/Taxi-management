// Regression tests for the backend review fixes: rate limits, wakeups, metering and the demo store.
process.env.TERMS_VERSION = 'v1'
process.env.APP_ENV = 'dev'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const https = require('node:https')
const { once } = require('node:events')
const { randomBytes } = require('node:crypto')
const { route } = require('../backend/cloudfunctions/orders')
const { defaultFareRule } = require('../backend/cloudfunctions/orders/shared/fare')
const { record, lastLeg } = require('../backend/cloudfunctions/orders/booking/trips')
const integrations = require('../backend/cloudfunctions/orders/notify/integrations')
const throttle = require('../backend/cloudfunctions/orders/core/throttle')
const privacy = require('../backend/cloudfunctions/orders/safety/privacy')
const { gateway } = require('../backend/realtime/index.cjs')
const { ticket } = require('../backend/cloudfunctions/orders/core/realtime')
const { WebSocket } = require('../backend/realtime/node_modules/ws')

const pickup = { name: '广场', latitude: 42.9, longitude: 129.5 }
const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
const expiry = { license: nextYear, vehicleLicense: nextYear, permit: nextYear, insurance: nextYear }
// About `m` metres north of the pickup.
const north = (m) => ({ ...pickup, latitude: pickup.latitude + m / 111195 })

// In-memory store, like the one in dispatch-fixes.test.cjs, with the box filter spots use.
function fixture() {
  const tables = {
    users: {},
    drivers: {},
    driverPresence: {},
    orders: {},
    offers: {},
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    declines: {},
    alerts: {},
    areas: {},
    dictionary: {},
    tickets: {},
    ratings: {},
    spots: {},
    retiredBindings: {},
    announcements: {},
    feedback: {},
    rateLimits: {},
  }
  let queue = Promise.resolve()
  const matches = (row, query) =>
    typeof query === 'function'
      ? query(row)
      : Object.entries(query).every(([k, v]) => (typeof v === 'function' ? v(row[k]) : row[k] === v))
  const finds = []
  const db = {
    point: ({ longitude, latitude }) => ({ longitude, latitude }),
    command: {
      in: (values) => (y) => values.includes(y),
      lte: (x) => (y) => y <= x,
      lt: (x) => (y) => y < x,
      gte: (x) => (y) => y >= x,
      before:
        ({ createdAt, id }) =>
        (row) =>
          row.createdAt < createdAt || (row.createdAt === createdAt && row._id < id),
      gt: (x) => (y) => y > x,
      or: (queries) => (row) => queries.some((q) => matches(row, q)),
      and: (queries) => (row) => queries.every((q) => matches(row, q)),
      within:
        ({ west, south, east, north }) =>
        (p) =>
          !!p && p.longitude >= west && p.longitude <= east && p.latitude >= south && p.latitude <= north,
    },
    runTransaction(fn) {
      const run = queue.then(() => fn(db))
      queue = run.catch(() => {})
      return run
    },
    read: async (t, id) => structuredClone(tables[t]?.[id] ?? null),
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
    count: async (t, q) => Object.values(tables[t] || {}).filter((r) => matches(r, q)).length,
    nearby: async () => [],
    find: async (t, q, { limit = 20, fields } = {}) => {
      finds.push({ t, q })
      return Object.values(tables[t] || {})
        .filter((r) => matches(r, q))
        .slice(0, limit ?? undefined)
        .map((r) => (fields ? Object.fromEntries(fields.map((k) => [k, r[k]])) : structuredClone(r)))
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
  const call = (uid, action, fields = {}) =>
    route(db, uid, { action, agreed: true, termsVersion: 'v1', ...fields }, {})
  return { tables, db, finds, user, driver, order, call }
}

test('#3 SOS retries merge and separate incidents are capped, with or without an incident ID', async () => {
  const { tables, call, user } = fixture()
  user('p')
  // An older client without an incident ID still raises an alert, and it counts toward the cap.
  await call('p', 'sos', {})
  for (let n = 0; n < 4; n++) await call('p', 'sos', { incidentId: 'incident-' + n })
  // A retry of a known incident still answers after the cap.
  assert.deepEqual(await call('p', 'sos', { incidentId: 'incident-0' }), {
    received: true,
    reporter: 'passenger',
  })
  await assert.rejects(call('p', 'sos', { incidentId: 'incident-5' }), { code: 'RATE_LIMITED' })
  await assert.rejects(call('p', 'sos', {}), { code: 'RATE_LIMITED' })
  assert.equal(Object.keys(tables.alerts).length, 5)
  // Older incidents leave the window.
  for (const row of Object.values(tables.alerts)) row.createdAt -= 11 * 60000
  await call('p', 'sos', { incidentId: 'incident-5' })
  assert.equal(Object.keys(tables.alerts).length, 6)
})

test('#4 reverse geocoding reuses nearby answers and the route skips far trips and loops', async (t) => {
  process.env.TENCENT_MAP_KEY = 'test-key'
  t.after(() => {
    delete process.env.TENCENT_MAP_KEY
    throttle.reset()
    integrations.addresses.clear()
  })
  throttle.reset()
  t.mock.method(https, 'get', () => assert.fail('no network call expected'))
  t.mock.method(https, 'request', () => assert.fail('no network call expected'))
  integrations.addresses.set(throttle.cell(pickup), '广场东门')
  for (let n = 0; n < 40; n++)
    assert.deepEqual(await integrations.reverse({ ...pickup, latitude: pickup.latitude + 0.00001 }, 'u'), {
      address: '广场东门',
    })
  const { call, user } = fixture()
  user('p')
  const far = await call('p', 'route', { from: pickup, to: north(150000) })
  assert.equal(far.points.length, 2)
  for (let n = 0; n < 30; n++) throttle.limit('loop', 30, 60000, 1000)
  assert.throws(() => throttle.limit('loop', 30, 60000, 1000), { code: 'RATE_LIMITED' })
  throttle.limit('loop', 30, 60000, 62000)
})

test('map lookup limits are counted in the database, so every function instance shares them', async (t) => {
  process.env.TENCENT_MAP_KEY = 'test-key'
  t.after(() => {
    delete process.env.TENCENT_MAP_KEY
    throttle.reset()
  })
  const { call, user, tables } = fixture()
  user('p')
  t.mock.method(https, 'get', () => {
    throw Error('offline')
  })
  for (let n = 0; n < 20; n++) await call('p', 'route', { from: pickup, to: north(3000) })
  const [row] = Object.values(tables.rateLimits)
  assert.equal(row.count, 20)
  // The row must not name the caller: it outlives a deleted account.
  assert.match(row._id, /^[0-9a-f]{32}$/)
  // A fresh instance has no local memory of the caller, but the shared count still refuses.
  throttle.reset()
  await assert.rejects(call('p', 'route', { from: pickup, to: north(3000) }), { code: 'RATE_LIMITED' })
  // The next window starts over.
  tables.rateLimits[row._id].since -= 61000
  throttle.reset()
  assert.equal((await call('p', 'route', { from: pickup, to: north(3000) })).points.length, 2)
})

test('#6 a read sends the trip route only after the requested time', async () => {
  const { call, user, driver, order } = fixture()
  user('p')
  driver('d', 'dr1', { activeOrderId: 'o1' })
  const now = Date.now()
  order('o1', {
    status: 'riding',
    driverId: 'dr1',
    acceptedAt: now - 600000,
    arrivedAt: now - 500000,
    boardedAt: now - 400000,
    fareRule: defaultFareRule,
    route: [
      [129.5, 42.9, now - 300000],
      [129.5, 42.91, now - 200000],
      [129.5, 42.92, now - 100000],
    ],
    tripMeters: 2200,
  })
  const plain = await call('p', 'get', { id: 'o1' })
  assert.ok(plain.trip)
  assert.equal(plain.trip.route, undefined)
  const recent = await call('p', 'get', { id: 'o1', routeAfter: now - 250000 })
  assert.deepEqual(
    recent.trip.route.map((p) => p[1]),
    [42.91, 42.92],
  )
  await assert.rejects(call('p', 'get', { id: 'o1', routeAfter: -1 }), { code: 'INVALID' })
})

test('#7 the revocation queue drains past one small batch and drops expired rows without a call', async (t) => {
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
  for (let n = 0; n < 45; n++)
    await db.set('retiredBindings', 'live' + n, { retryAt: 0, expiresAt: now + 60000 })
  for (let n = 0; n < 5; n++) await db.set('retiredBindings', 'old' + n, { retryAt: 0, expiresAt: now - 1 })
  const sent = []
  t.mock.method(global, 'fetch', async (url, { body }) => {
    sent.push(JSON.parse(body).bindingId)
    return { ok: true }
  })
  assert.equal(await privacy.drainBindings(db, now), 0)
  assert.equal(sent.length, 45)
  assert.ok(sent.every((id) => id.startsWith('live')))
  assert.deepEqual(tables.retiredBindings, {})
})

test('#8 pickup spots come from a box around the caller', async () => {
  const { tables, finds, call, user } = fixture()
  user('p')
  for (let n = 0; n < 320; n++)
    tables.spots['far' + n] = {
      _id: 'far' + n,
      enabled: true,
      kind: 'pickup',
      name: '远处' + n,
      location: north(20000),
    }
  tables.spots.near = { _id: 'near', enabled: true, kind: 'pickup', name: '北门', location: north(300) }
  const rows = await call('p', 'spots', { location: pickup })
  assert.deepEqual(
    rows.map((r) => r.id),
    ['near'],
  )
  assert.ok(finds.some((f) => f.t === 'spots' && typeof f.q.location === 'function'))
})

test('#10 a location report locks the running trip before the driver record', async () => {
  const { db, tables, call, user, driver, order } = fixture()
  user('p')
  driver('d', 'dr1', { activeOrderId: 'o1' })
  const now = Date.now()
  order('o1', { status: 'riding', driverId: 'dr1', acceptedAt: now - 1000, boardedAt: now - 1000, route: [] })
  const reads = []
  const read = db.read
  db.read = async (t, id) => {
    reads.push(t)
    return read(t, id)
  }
  await call('d', 'report', { location: north(10) })
  const locked = reads.slice(reads.lastIndexOf('users'))
  assert.ok(locked.indexOf('orders') < locked.indexOf('drivers'))
  assert.equal(tables.orders.o1.route.length, 1)
})

test('#12 the metered trip includes the leg from the pickup and the leg to the drop-off', async () => {
  const { db } = fixture()
  const now = Date.now()
  const o = {
    id: 'o1',
    status: 'riding',
    pickup: { longitude: pickup.longitude, latitude: pickup.latitude },
    boardedAt: now - 60000,
    route: [],
    tripMeters: 0,
  }
  let saved = {}
  db.update = async (_t, _id, patch) => {
    saved = patch
  }
  await record(db, o, north(500), now)
  assert.ok(Math.abs(saved.tripMeters - 500) < 5)
  assert.equal(saved.route.length, 2)
  // Still at the pickup: the route starts there without counting distance.
  await record(db, { ...o, route: [] }, north(5), now)
  assert.equal(saved.route.length, 1)
  assert.equal(saved.tripMeters, 0)
  // A pickup the car could not have left from starts the route at the report.
  await record(db, { ...o, boardedAt: now - 1000, route: [] }, north(50000), now)
  assert.equal(saved.route.length, 1)
  const end = lastLeg(
    { ...o, route: [[pickup.longitude, north(500).latitude, now - 10000]], tripMeters: 500 },
    north(520),
    now,
  )
  assert.ok(end.tripMeters > 515 && end.tripMeters < 525)
  assert.equal(lastLeg({ ...o, status: 'completed' }, north(520), now), null)
})

test('#13 deep history offsets and rating ranks are refused; an older ticket does not hide an appeal', async () => {
  const { tables, call, user, driver } = fixture()
  user('p')
  driver('d', 'dr1')
  await assert.rejects(call('p', 'history', { offset: 1001 }), { code: 'INVALID' })
  await call('p', 'history', { offset: 1000 })
  await assert.rejects(
    call('d', 'ratings', { before: { id: '1700000000000-1000', createdAt: 1700000000000 } }),
    {
      code: 'INVALID',
    },
  )
  tables.tickets.c1 = {
    _id: 'c1',
    kind: 'complaint',
    driverId: 'dr1',
    status: 'resolved',
    fault: 'driver',
    category: '服务态度',
    createdAt: 1,
  }
  tables.tickets.note = { _id: 'note', kind: 'feedback', parentId: 'c1', createdAt: 2 }
  const { ticketId } = await call('d', 'appeal', { ticketId: 'c1', content: '当时乘客要求改道' })
  assert.notEqual(ticketId, 'note')
  assert.equal(tables.tickets[ticketId].kind, 'appeal')
})

test('S3 a driver cannot decline a far call, nor arrive from a far spot while their reports are stale', async () => {
  const { tables, call, user, driver, order } = fixture()
  user('p')
  driver('d', 'dr1')
  order('far', { pickup: { longitude: pickup.longitude, latitude: north(30000).latitude } })
  assert.deepEqual(await call('d', 'decline', { id: 'far', reason: '距离太远' }), { declined: true })
  assert.deepEqual(tables.declines, {})
  // Accepted, then the reports stop 30 km from the pickup.
  const now = Date.now()
  order('o1', { status: 'accepted', driverId: 'dr1', acceptedAt: now - 60000 })
  tables.drivers.dr1.activeOrderId = 'o1'
  tables.users.p.activeOrderId = 'o1'
  Object.assign(tables.driverPresence.dr1, {
    lastSeenAt: now - 120000,
    location: { longitude: pickup.longitude, latitude: north(30000).latitude },
    activeOrderId: 'o1',
  })
  await assert.rejects(call('d', 'arrive', { id: 'o1', location: pickup }))
  assert.equal(tables.orders.o1.status, 'accepted')
})

test('A: a family member with no account opens a live share link; a lapsed link still fails', async () => {
  const { tables, call, user, driver, order } = fixture()
  user('p')
  driver('d', 'dr1')
  order('o1', {
    status: 'accepted',
    driverId: 'dr1',
    shareToken: 'share-token-abcdef',
    shareUntil: Date.now() + 60000,
  })
  const view = await call('family', 'shared', { token: 'share-token-abcdef' })
  assert.equal(view.status, 'accepted')
  assert.ok(!('phone' in view))
  assert.doesNotMatch(JSON.stringify(view), /1390000/)
  assert.equal(tables.users.family, undefined)
  tables.orders.o1.shareUntil = Date.now() - 1
  await assert.rejects(call('family', 'shared', { token: 'share-token-abcdef' }), { code: 'STATE_CHANGED' })
  tables.orders.o1.shareUntil = Date.now() + 60000
  user('closed', { status: 'blocked' })
  await assert.rejects(call('closed', 'shared', { token: 'share-token-abcdef' }), { code: 'UNAUTHENTICATED' })
  await assert.rejects(call('', 'shared', { token: 'share-token-abcdef' }), { code: 'UNAUTHENTICATED' })
})

test('B and staff stops: the profile shows the account number and a stopped driver gets no application', async () => {
  const { tables, call, driver } = fixture()
  driver('d', 'dr1')
  const profile = await call('d', 'profile')
  assert.equal(profile.phone, tables.users.d.phone.slice(0, 3) + '****' + tables.users.d.phone.slice(-4))
  tables.drivers.dr1.status = 'disabled'
  tables.drivers.dr1.reason = '证件过期'
  const session = await call('d', 'login')
  assert.deepEqual(session.application, { status: 'disabled', reason: '证件过期' })
})

test('a 称呼 cannot hide a phone number in full-width digits or separators', async () => {
  const { call, user } = fixture()
  user('p')
  await assert.rejects(call('p', 'nickname', { nickname: '张 １３８-0013' }), /称呼/)
  await call('p', 'nickname', { nickname: '张女士' })
})

test('#5 an assignment wakes the passenger, and again when the offer lapses', async (t) => {
  const sql = fs.readFileSync('backend/database/020_assignment_wakeups.sql', 'utf8')
  assert.match(sql, /'order:' \|\| NEW\._id/)
  assert.match(sql, /'due:' \|\| NEW\._id/)
  const secret = randomBytes(32).toString('hex')
  const live = gateway(secret, async () => true)
  t.after(() => live.close())
  live.server.listen(0, '127.0.0.1')
  await once(live.server, 'listening')
  const socket = new WebSocket('ws://127.0.0.1:' + live.server.address().port + '/live', {
    headers: {
      Authorization: 'Bearer ' + ticket({ action: 'get' }, { status: 'pending', id: 'o1' }, secret),
    },
  })
  await once(socket, 'open')
  t.after(() => socket.close())
  const started = Date.now()
  const woke = once(socket, 'message')
  live.notify('due:o1:' + (started + 100))
  live.notify('due:o1:garbage')
  assert.equal(String((await woke)[0]), 'change')
  assert.ok(Date.now() - started >= 100)
})

test('#1 #2 bursts of live changes and socket failures do not refresh every page at once', (t) => {
  const { Subscription } = require('../.test-build/services/subscription')
  let now = 100000,
    wakes = 0
  const timers = []
  t.mock.method(Date, 'now', () => now)
  t.mock.method(global, 'setTimeout', (fn, ms) => {
    timers.push({ fn, ms })
    return timers.length
  })
  t.mock.method(global, 'clearTimeout', () => {})
  const feed = new Subscription()
  let changed, failed
  feed.ensure(
    'k',
    (c, f) => {
      changed = c
      failed = f
      return () => {}
    },
    () => wakes++,
  )
  for (let n = 0; n < 20; n++) changed()
  assert.equal(wakes, 1)
  assert.equal(timers.length, 1)
  assert.ok(timers[0].ms >= 3000)
  timers.shift().fn()
  assert.equal(wakes, 2)
  now += 10000
  failed()
  // The fallback read waits at least until the retry time, not now.
  assert.equal(wakes, 2)
  assert.ok(timers.at(-1).ms >= 5000)
})

test('#14 a map pick without a name or address gets a readable label', async (t) => {
  global.wx = { chooseLocation: async () => ({ name: '', address: '', latitude: 42.9, longitude: 129.5 }) }
  t.after(() => delete global.wx)
  const { config } = require('../.test-build/config')
  config.environment = 'test'
  const { choose } = require('../.test-build/services/location')
  assert.equal((await choose()).name, '地图选点')
})

test('#15 B the demo store keeps one phone number, server limits and bounded lists', async (t) => {
  const storage = new Map()
  global.wx = {
    getStorageSync: (k) => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: (k) => storage.delete(k),
  }
  t.after(() => delete global.wx)
  const demo = require('../.test-build/services/demo')
  const { local } = require('../.test-build/services/local')
  demo.reset()
  demo.save({ ...demo.load(), verified: true })
  assert.equal(demo.load().driver.phone, demo.demoPhone)
  assert.equal((await local.request('login', {})).phone, demo.demoPhone)
  await assert.rejects(local.request('feedback', { content: 'x'.repeat(301) }), { code: 'INVALID' })
  for (let n = 0; n < 5; n++) await local.request('feedback', { content: '建议' + n })
  await assert.rejects(local.request('feedback', { content: '再来一条' }), { code: 'RATE_LIMITED' })
  await assert.rejects(local.request('requestChange', {}), /资料没有变化/)
  const s = demo.load()
  const kept = demo.prune({
    ...s,
    feedback: Array.from({ length: 80 }, (_, n) => String(n)),
    notes: { gone: '南门' },
    extras: { gone: [] },
  })
  assert.equal(kept.feedback.length, demo.demoListLimit)
  assert.deepEqual(kept.notes, {})
  assert.deepEqual(kept.extras, {})
})

test('a driver at road speed stays in range between reports, but a far jump is refused', async () => {
  const { driftMeters } = require('../backend/cloudfunctions/orders/shared/contracts')
  assert.equal(driftMeters(0, 1000), 250)
  assert.equal(driftMeters(0, 9500), 332.5)
  assert.equal(driftMeters(0, 60000), 1000)
  const { tables, call, driver } = fixture()
  driver('d', 'dr1')
  tables.driverPresence.dr1.lastSeenAt = Date.now() - 9500
  // 300 m past the last report after 9.5 s at about 110 km/h.
  assert.deepEqual(await call('d', 'nearby', { location: north(300) }), [])
  await assert.rejects(call('d', 'nearby', { location: north(1500) }), { code: 'OUT_OF_RANGE' })
  tables.driverPresence.dr1.lastSeenAt = Date.now()
  await assert.rejects(call('d', 'nearby', { location: north(300) }), { code: 'OUT_OF_RANGE' })
})

test('a passenger cannot be connected to a driver who has deleted their account', async () => {
  const { call, user, driver, order, tables } = fixture()
  user('p')
  driver('d', 'dr1')
  order('o1', { status: 'completed', driverId: 'dr1', completedAt: Date.now() - 60000 })
  assert.equal((await call('p', 'contact', { id: 'o1' })).phone, tables.drivers.dr1.phone)
  Object.assign(tables.drivers.dr1, { status: 'deleted', phone: 'deleted:dr1', boundOpenid: '' })
  await assert.rejects(call('p', 'contact', { id: 'o1' }), { message: /司机已注销/ })
})

test('a failed expiry run still raises the alert for a trip whose driver went silent', async () => {
  const { db, user, driver, order, tables } = fixture()
  const { sweep } = require('../backend/cloudfunctions/orders/maintenance')
  user('p')
  driver('d', 'dr1', { activeOrderId: 'o1' })
  order('o1', { status: 'riding', driverId: 'dr1', boardedAt: Date.now() - 3600000 })
  tables.driverPresence.dr1 = { _id: 'dr1', lastSeenAt: Date.now() - 3600000 }
  db.silentTrips = async () => ['o1']
  db.expireBatch = async () => {
    throw Object.assign(Error('busy'), { code: 'POOL_BUSY' })
  }
  await assert.rejects(sweep(db), { code: 'POOL_BUSY' })
  assert.deepEqual(
    Object.values(tables.alerts).map((a) => a.kind),
    ['silent'],
  )
})
