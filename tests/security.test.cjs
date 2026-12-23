const test = require('node:test')
const assert = require('node:assert/strict')
const { driverFor, applicationInput } = require('../backend/cloudfunctions/orders/account/drivers')
const { dayStart } = require('../backend/cloudfunctions/orders/shared/contracts')
const { presenceUpdate } = require('../backend/cloudfunctions/orders/booking/fleet')
const {
  mask,
  orderView,
  filters,
  driverInput,
  settingsInput,
  authenticate,
  issue,
} = require('../backend/cloudfunctions/admin/core/policy')
const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
const bcrypt = require('../backend/cloudfunctions/admin/node_modules/bcryptjs')
const jwt = require('../backend/cloudfunctions/admin/node_modules/jsonwebtoken')
const phone = '13800000000'
function repo() {
  const store = { users: {}, drivers: { d: { _id: 'd', phone, status: 'active', boundOpenid: '' } } }
  return {
    store,
    async read(t, id) {
      return store[t][id]
    },
    async set(t, id, data) {
      store[t][id] = data
    },
    async update(t, id, patch) {
      Object.assign(store[t][id], patch)
    },
  }
}
test('driver rights need an approved record bound to the same verified phone', async () => {
  const db = repo()
  db.store.drivers.d.boundOpenid = 'a'
  const user = { role: 'driver', status: 'active', driverId: 'd', phone }
  assert.equal((await driverFor(db, 'a', user)).boundOpenid, 'a')
  await assert.rejects(driverFor(db, 'b', user))
  await assert.rejects(driverFor(db, 'a', { ...user, phone: '13900000000' }))
  db.store.drivers.d.status = 'pending'
  await assert.rejects(driverFor(db, 'a', user), (e) => e.code === 'DRIVER_REVOKED')
  db.store.drivers.d.status = 'active'
  await assert.rejects(driverFor(db, 'a', { ...user, status: 'blocked' }))
})
test('driver applications are validated server side', () => {
  const year = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
  const photos = Object.fromEntries(
    ['idCard', 'license', 'vehicleLicense', 'vehiclePhoto', 'face'].map((k) => [
      k,
      'cloud://e/p/' + k + '.jpg',
    ]),
  )
  const expiry = { license: year, vehicleLicense: year, permit: year, insurance: year }
  const papers = { seats: 5, photos, expiry }
  assert.deepEqual(applicationInput({ name: ' 王师傅 ', plate: '吉h 12345', model: '大众捷达', ...papers }), {
    name: '王师傅',
    plate: '吉H12345',
    vehicleModel: '大众捷达',
    seats: 5,
    photos,
    expiry,
  })
  assert.throws(() => applicationInput({ name: '王', plate: '吉H12345', model: '捷达', ...papers }))
  assert.throws(() => applicationInput({ name: '王师傅', plate: '12345', model: '捷达', ...papers }))
  // Papers are required, must be cloud files and must still be valid.
  const valid = { name: '王师傅', plate: '吉H12345', model: '捷达' }
  // Papers are optional, but any that are sent must still be cloud files and valid.
  assert.doesNotThrow(() => applicationInput({ ...valid, seats: 5 }))
  assert.throws(() =>
    applicationInput({ ...valid, ...papers, photos: { ...photos, idCard: 'http://x/a.jpg' } }),
  )
  assert.throws(() => applicationInput({ ...valid, ...papers, seats: 12 }), /核载/)
  assert.throws(
    () => applicationInput({ ...valid, ...papers, expiry: { ...expiry, permit: '2020-01-01' } }),
    /已过期/,
  )
  assert.throws(() =>
    applicationInput({ ...valid, ...papers, expiry: { ...expiry, insurance: '2030-02-30' } }),
  )
})
test('driver location throttling preserves stationary presence', () => {
  const d = { location: { longitude: 129, latitude: 42 }, lastSeenAt: 100, locationUpdatedAt: 100 }
  const moved = { longitude: 129, latitude: 42.001 }
  assert.deepEqual(
    presenceUpdate(d, moved, 9599, (p) => p),
    {},
  )
  assert.deepEqual(
    presenceUpdate(d, d.location, 30100, (p) => p),
    { lastSeenAt: 30100 },
  )
  assert.equal(presenceUpdate(d, moved, 9600, (p) => p).locationUpdatedAt, 9600)
})
test('daily counts start at China midnight', () =>
  assert.equal(dayStart(Date.parse('2026-01-02T01:03:00Z')), Date.parse('2026-01-01T16:00:00Z')))
test('order lists and exports cannot disclose passenger numbers or identity', () => {
  const row = { passengerPhone: phone, passengerOpenid: 'private', reason: 'test' }
  assert.equal(orderView(row).passengerPhone, '138****0000')
  assert.equal(orderView(row).passengerOpenid, undefined)
  assert.equal(orderView(row, true).passengerPhone, '138****0000')
  assert.equal(mask('bad phone'), '—')
  assert.throws(() => filters({ phone: { $ne: '' } }, {}))
  assert.throws(() => filters({ status: 'anything' }, {}))
  assert.throws(() => driverInput({ phone: 42 }))
  assert.throws(() => settingsInput({ orderTimeoutSeconds: 0, radiusMeters: 2500 }))
})
test('admin actions reject wrong credentials, expired tokens and unknown actions', async () => {
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  const admin = { _id: 'a', staffRole: 'owner', passwordHash: await bcrypt.hash('local-test', 4) }
  await assert.rejects(issue(admin, 'wrong'))
  const token = await issue(admin, 'local-test')
  const { startedAt, ...identity } = authenticate('Bearer ' + token)
  assert.deepEqual(identity, { id: 'a', version: 0 })
  assert.ok(Math.abs(startedAt - Date.now()) < 5000)
  assert.throws(() =>
    authenticate(
      'Bearer ' +
        jwt.sign({ sub: 'a' }, process.env.ADMIN_TOKEN_SECRET, {
          expiresIn: -5,
          audience: 'jindalai-admin',
        }),
    ),
  )
  await assert.rejects(handleAdmin({}, '', { action: 'dashboard' }))
  const fake = { read: async () => admin }
  await assert.rejects(handleAdmin(fake, 'Bearer ' + token, { action: 'deleteLogs' }))
  delete process.env.ADMIN_TOKEN_SECRET
  assert.throws(() => authenticate('Bearer ' + token))
})
test('status updates are audited and cannot leave an active pickup stranded', async () => {
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  const admin = { _id: 'a', staffRole: 'owner', passwordHash: await bcrypt.hash('local-test', 4) }
  const token = 'Bearer ' + (await issue(admin, 'local-test'))
  const db = {
    admins: { a: admin },
    driverPresence: {},
    drivers: { d: { activeOrderId: 'o', online: true, status: 'active' } },
    adminLogs: [],
  }
  const fake = {
    runTransaction: (fn) => fn(fake),
    // No staffRoles rows: roles resolve to the built-in definitions.
    find: async () => [],
    read: async (t, id) => db[t]?.[id],
    update: async (t, id, values) => Object.assign(db[t][id], values),
    insert: async (t, values) => db[t].push(values),
  }
  const input = { action: 'driverStatus', id: 'd', enabled: false }
  await assert.rejects(handleAdmin(fake, token, input))
  assert.equal(db.adminLogs.length, 0)
  db.drivers.d.activeOrderId = ''
  await assert.rejects(handleAdmin(fake, token, input))
  await handleAdmin(fake, token, { ...input, reason: '审核未通过' })
  assert.equal(db.drivers.d.online, false)
  assert.equal(db.drivers.d.status, 'disabled')
  assert.equal(db.adminLogs[0].adminId, 'a')
  admin.status = 'disabled'
  await assert.rejects(issue(admin, 'local-test'))
  await assert.rejects(handleAdmin(fake, token, { action: 'dashboard' }), { status: 401 })
  admin.status = 'active'
  admin.sessionVersion = 1
  await assert.rejects(handleAdmin(fake, token, { ...input, enabled: true }), { status: 401 })
  assert.equal(db.drivers.d.status, 'disabled')
  assert.equal(db.adminLogs.length, 1)
  const fresh = 'Bearer ' + (await issue(admin, 'local-test'))
  await handleAdmin(fake, fresh, { ...input, enabled: true })
  assert.equal(db.drivers.d.status, 'active')
  delete process.env.ADMIN_TOKEN_SECRET
})
test('administrators approve or reject applications but can never create a driver', async () => {
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  const admin = { _id: 'a', staffRole: 'owner', passwordHash: await bcrypt.hash('local-test', 4) }
  const token = 'Bearer ' + (await issue(admin, 'local-test'))
  const db = {
    admins: { a: admin },
    users: { u: { _id: 'u', status: 'active', phone, driverId: '', applicationId: 'd', role: 'passenger' } },
    drivers: {
      d: { reviewRevision: 'first', status: 'pending', phone, boundOpenid: 'u' },
      r: { reviewRevision: 'first', status: 'pending', phone: '13900000000', boundOpenid: 'v' },
    },
    adminLogs: [],
  }
  const fake = {
    runTransaction: (fn) => fn(fake),
    // No staffRoles rows: roles resolve to the built-in definitions.
    find: async () => [],
    read: async (t, id) => db[t]?.[id],
    update: async (t, id, values) => Object.assign(db[t][id], values),
    insert: async (t, values) => db[t].push(values),
  }
  await assert.rejects(handleAdmin(fake, token, { action: 'saveDriver', data: { name: '新司机' } }))
  await assert.rejects(handleAdmin(fake, token, { action: 'reviewDriver', id: 'r', approve: false }))
  await handleAdmin(fake, token, {
    action: 'reviewDriver',
    id: 'r',
    revision: 'first',
    approve: false,
    reason: '资料不全',
  })
  assert.equal(db.drivers.r.status, 'rejected')
  await handleAdmin(fake, token, { action: 'reviewDriver', id: 'd', revision: 'first', approve: true })
  assert.equal(db.drivers.d.status, 'active')
  assert.deepEqual([db.users.u.role, db.users.u.driverId], ['driver', 'd'])
  await assert.rejects(handleAdmin(fake, token, { action: 'reviewDriver', id: 'd', approve: true }))
  assert.equal(db.adminLogs.length, 2)
  delete process.env.ADMIN_TOKEN_SECRET
})

test('staff validation rejects impossible dates and values outside the database integer range', async () => {
  const command = { range: (from, to) => [from, to] }
  assert.throws(() => filters({ date: '2025-02-29' }, command), { safe: true })
  const [from, to] = filters({ date: '2024-02-29' }, command).createdAt
  assert.equal(from, Date.parse('2024-02-29T00:00:00+08:00'))
  assert.equal(to - from, 86400000)
  assert.throws(
    () =>
      settingsInput({
        serviceCity: '本地',
        radiusMeters: 2500,
        orderTimeoutSeconds: 2147483648,
        announcement: '',
      }),
    { safe: true },
  )
  await assert.rejects(handleAdmin({}, '', null), { safe: true })
})

test('admin preflight denies opaque origins and insecure production origins', async (t) => {
  const { main } = require('../backend/cloudfunctions/admin')
  const previous = { ...process.env }
  t.after(() => {
    for (const name of ['ADMIN_ORIGIN', 'APP_ENV']) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  })
  process.env.APP_ENV = 'prod'
  for (const origin of ['null', '*', 'http://console.example.invalid', 'https://console.example.invalid']) {
    process.env.ADMIN_ORIGIN = origin
    const result = await main({ httpMethod: 'OPTIONS', headers: { origin } })
    assert.equal(result.statusCode, origin.startsWith('https:') ? 200 : 403)
  }
})
