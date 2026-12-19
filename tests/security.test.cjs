const test = require('node:test')
const assert = require('node:assert/strict')
const { bind, driverFor, dayStart } = require('../cloudfunctions/orders/session')
const { presenceUpdate } = require('../cloudfunctions/orders/fleet')
const {
  mask,
  orderView,
  filters,
  driverInput,
  settingsInput,
  authenticate,
  issue,
} = require('../cloudfunctions/admin/policy')
const { handleAdmin } = require('../cloudfunctions/admin/service')
const bcrypt = require('../cloudfunctions/admin/node_modules/bcryptjs')
const jwt = require('../cloudfunctions/admin/node_modules/jsonwebtoken')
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
test('only an active driver with a verified matching number binds once', async () => {
  const db = repo()
  const unverified = await bind(db, 'a', null, 'd', 1)
  assert.equal(unverified.role, 'passenger')
  const other = await bind(db, 'b', '13900000000', 'd', 2)
  assert.equal(other.role, 'passenger')
  const driver = await bind(db, 'a', phone, 'd', 3)
  assert.equal(driver.role, 'driver')
  assert.equal((await driverFor(db, 'a', driver)).boundOpenid, 'a')
  await assert.rejects(bind(db, 'b', phone, 'd', 4))
  await assert.rejects(bind(db, 'x', phone, 'd', 4))
  db.store.drivers.d.status = 'disabled'
  await assert.rejects(driverFor(db, 'a', driver))
  assert.equal((await bind(db, 'a', phone, 'd', 5)).role, 'passenger')
})
test('blocked identity cannot acquire driver rights', async () => {
  const db = repo()
  db.store.users.p = { role: 'passenger', status: 'blocked' }
  const s = await bind(db, 'p', phone, 'd', 1)
  assert.equal(s.status, 'blocked')
  assert.equal(db.store.drivers.d.boundOpenid, '')
})
test('driver location throttling preserves stationary presence', () => {
  const d = { location: { longitude: 129, latitude: 42 }, lastSeenAt: 100, locationUpdatedAt: 100 }
  const moved = { longitude: 129, latitude: 42.001 }
  assert.deepEqual(
    presenceUpdate(d, moved, 15099, (p) => p),
    {},
  )
  assert.deepEqual(
    presenceUpdate(d, d.location, 30100, (p) => p),
    { lastSeenAt: 30100 },
  )
  assert.equal(presenceUpdate(d, moved, 15100, (p) => p).locationUpdatedAt, 15100)
})
test('daily counts start at China midnight', () =>
  assert.equal(dayStart(Date.parse('2026-01-02T01:03:00Z')), Date.parse('2026-01-01T16:00:00Z')))
test('order lists and exports cannot disclose passenger numbers or identity', () => {
  const row = { passengerPhone: phone, passengerOpenid: 'private', reason: 'test' }
  assert.equal(orderView(row).passengerPhone, '138****0000')
  assert.equal(orderView(row).passengerOpenid, undefined)
  assert.equal(orderView(row, true).passengerPhone, phone)
  assert.equal(mask('bad phone'), '—')
  assert.throws(() => filters({ phone: { $ne: '' } }, {}))
  assert.throws(() => filters({ status: 'anything' }, {}))
  assert.throws(() => driverInput({ phone: 42 }))
  assert.throws(() => settingsInput({ orderTimeoutSeconds: 0, radiusMeters: 2500 }))
})
test('admin actions reject wrong credentials, expired tokens and unknown actions', async () => {
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  const admin = { _id: 'a', passwordHash: await bcrypt.hash('local-test', 4) }
  await assert.rejects(issue(admin, 'wrong'))
  const token = await issue(admin, 'local-test')
  assert.equal(authenticate('Bearer ' + token), 'a')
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
  const fake = { collection: () => ({ doc: () => ({ get: async () => ({ data: admin }) }) }) }
  await assert.rejects(handleAdmin(fake, 'Bearer ' + token, { action: 'deleteLogs' }))
  delete process.env.ADMIN_TOKEN_SECRET
  assert.throws(() => authenticate('Bearer ' + token))
})
test('status updates are audited and cannot leave an active pickup stranded', async () => {
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  const admin = { _id: 'a', passwordHash: await bcrypt.hash('local-test', 4) }
  const token = 'Bearer ' + (await issue(admin, 'local-test'))
  const db = {
    admins: { a: admin },
    drivers: { d: { activeOrderId: 'o', online: true, status: 'active' } },
    adminLogs: [],
  }
  const fake = {
    runTransaction: (fn) => fn(fake),
    collection: (t) => ({
      doc: (id) => ({
        get: async () => ({ data: db[t][id] }),
        update: async ({ data }) => Object.assign(db[t][id], data),
      }),
      add: async ({ data }) => db[t].push(data),
    }),
  }
  const input = { action: 'driverStatus', id: 'd', enabled: false }
  await assert.rejects(handleAdmin(fake, token, input))
  assert.equal(db.adminLogs.length, 0)
  db.drivers.d.activeOrderId = ''
  await handleAdmin(fake, token, input)
  assert.equal(db.drivers.d.online, false)
  assert.equal(db.drivers.d.status, 'disabled')
  assert.equal(db.adminLogs[0].adminId, 'a')
  delete process.env.ADMIN_TOKEN_SECRET
})
