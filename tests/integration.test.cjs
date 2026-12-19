const test = require('node:test')
const assert = require('node:assert/strict')
process.env.SMS_CODE_SECRET = 'fixture-secret-0123456789'
const { route, sweep } = require('../cloudfunctions/orders')
const { distance } = require('../cloudfunctions/orders/dispatch')
const Place = { name: '模拟上车点', latitude: 42, longitude: 129 }
const driverPhone = '13900000000'
const passengerPhone = '13800000000'
function fixture() {
  const tables = {
    users: {},
    orders: {},
    offers: {},
    smsCodes: {},
    smsPhones: {},
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    drivers: {},
    feedback: {},
  }
  const messages = []
  const verifications = []
  const wechat = {
    openapi: {
      phonenumber: {
        getPhoneNumber: async ({ code }) => {
          verifications.push(code)
          return { phoneInfo: { purePhoneNumber: code === 'driver' ? driverPhone : passengerPhone } }
        },
      },
      subscribeMessage: { send: async (data) => messages.push(data) },
    },
  }
  function matches(row, query) {
    return Object.entries(query).every(([key, value]) =>
      typeof value === 'function' ? value(row[key]) : row[key] === value,
    )
  }
  const db = {
    Geo: {
      Point: class {
        constructor(longitude, latitude) {
          Object.assign(this, { longitude, latitude })
        }
      },
    },
    command: {
      gte: (x) => (y) => y >= x,
      lte: (x) => (y) => y <= x,
      gt: (x) => (y) => y > x,
      neq: (x) => (y) => y !== x,
    },
    runTransaction: async (fn) => fn(db),
    collection(table) {
      const rows = tables[table]
      return {
        doc(id) {
          return {
            async get() {
              return { data: structuredClone(rows[id] || null) }
            },
            async set({ data }) {
              rows[id] = { ...data, _id: id }
            },
            async update({ data }) {
              Object.assign(rows[id], data)
            },
            async remove() {
              delete rows[id]
            },
          }
        },
        async add({ data }) {
          const _id = table + Object.keys(rows).length
          rows[_id] = { ...data, _id }
          return { _id }
        },
        where(query) {
          const data = Object.values(rows).filter((r) => matches(r, query))
          return {
            field() {
              return this
            },
            limit() {
              return this
            },
            get: async () => ({ data }),
            count: async () => ({ total: data.length }),
            update: async ({ data: patch }) => {
              for (const row of data) Object.assign(rows[row._id], patch)
              return { stats: { updated: data.length } }
            },
          }
        },
        aggregate() {
          let list
          return {
            geoNear({ near, key, query, maxDistance }) {
              list = Object.values(rows)
                .filter((r) => matches(r, query))
                .map((r) => ({ ...r, meters: distance(near, r[key]) }))
                .filter((r) => r.meters <= maxDistance)
              return this
            },
            project() {
              return this
            },
            count() {
              list = [{ available: list.length }]
              return this
            },
            end: async () => ({ list }),
          }
        },
      }
    },
  }
  const inbox = {}
  const sms = async (phone, code) => {
    inbox[phone] = code
  }
  const call = (user, action, fields = {}) => route(db, user, { action, ...fields }, wechat, sms)
  // SMS binding as a user does it: request a code, then submit it.
  async function verify(user, phone) {
    await call(user, 'login')
    await call(user, 'sendCode', { phone })
    return call(user, 'bindPhone', { phone, code: inbox[phone] })
  }
  // In-app application, then the approval an administrator makes in the console.
  async function becomeDriver(user, phone) {
    await verify(user, phone)
    await call(user, 'apply', { name: '测试司机', plate: '吉H12345', model: '测试车型' })
    const id = tables.users[user].applicationId
    tables.drivers[id].status = 'active'
    Object.assign(tables.users[user], { role: 'driver', driverId: id })
  }
  return { db, tables, call, verifications, messages, verify, becomeDriver, inbox }
}
test('two distinct identities complete a pickup through the cloud routes, including one post-commit notification', async () => {
  const { call, messages, verify, becomeDriver } = fixture()
  process.env.ACCEPT_TEMPLATE_ID = 'fixture'
  process.env.ACCEPT_TEMPLATE_FIELDS = '{"thing1":"plate"}'
  const passenger = await call('p', 'login', { role: 'driver' })
  assert.equal(passenger.driver, null)
  await assert.rejects(call('p', 'create', { pickup: Place, requestId: 'without-phone' }))
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const driver = await call('d', 'login')
  assert.equal(driver.driver.plate, '吉H12345')
  await assert.rejects(call('p', 'duty', { online: true, location: Place }))
  await call('d', 'duty', { online: true, location: Place })
  assert.equal((await call('p', 'availability', { location: Place })).available, 1)
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'fixture-001', subscribed: true })
  const offers = await call('d', 'nearby', { location: Place })
  assert.equal(offers[0].id, id)
  assert.equal(JSON.stringify(offers).includes(passengerPhone), false)
  await assert.rejects(call('d', 'get', { id }))
  await call('d', 'accept', { id, location: Place })
  await call('d', 'accept', { id, location: Place })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].touser, 'p')
  assert.equal((await call('p', 'availability', { location: Place })).available, 0)
  assert.equal((await call('d', 'get', { id })).phone, passengerPhone)
  assert.equal((await call('p', 'get', { id })).driver.phone, driverPhone)
  await call('d', 'arrive', { id })
  assert.equal((await call('p', 'get', { id })).status, 'arrived')
  await call('d', 'complete', { id })
  assert.equal((await call('d', 'login')).driver.count, 1)
  assert.equal((await call('p', 'get', { id })).driver, undefined)
  assert.equal((await call('d', 'get', { id })).phone, undefined)
  assert.equal((await call('p', 'availability', { location: Place })).available, 1)
})
test('scheduled cleanup expires overdue calls without an open client', async () => {
  const { call, tables, db, verify } = fixture()
  await call('p', 'login')
  await verify('p', passengerPhone)
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'fixture-002' })
  tables.orders[id].expiresAt = Date.now() - 10
  await sweep(db)
  assert.equal(tables.orders[id].status, 'expired')
  assert.equal(tables.users.p.activeOrderId, '')
  assert.equal((await sweep(db)).checked, 0)
})

test('SMS codes expire, lock after five wrong tries and cannot be resent within 60 s', async () => {
  const { call, inbox, tables } = fixture()
  await call('p', 'login')
  await call('p', 'sendCode', { phone: passengerPhone })
  await assert.rejects(call('p', 'sendCode', { phone: passengerPhone }), (e) => e.code === 'RATE_LIMITED')
  const wrong = inbox[passengerPhone] === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++)
    await assert.rejects(call('p', 'bindPhone', { phone: passengerPhone, code: wrong }), (e) => e.code === 'CODE_INVALID')
  await assert.rejects(call('p', 'bindPhone', { phone: passengerPhone, code: inbox[passengerPhone] }))
  assert.equal(tables.users.p.phone, '')
  tables.smsCodes.p.sentAt -= 61000
  await call('p', 'sendCode', { phone: passengerPhone })
  tables.smsCodes.p.expiresAt = Date.now() - 1
  await assert.rejects(call('p', 'bindPhone', { phone: passengerPhone, code: inbox[passengerPhone] }))
  assert.equal(JSON.stringify(tables.smsCodes).includes(inbox[passengerPhone] + '"'), false)
})
test('the test number 1234567890 binds with 123456 for several accounts, sends no SMS and is off in production', async () => {
  const { call, inbox, tables } = fixture()
  const phone = '1234567890'
  for (const user of ['r1', 'r2']) {
    await call(user, 'login')
    await call(user, 'sendCode', { phone })
    await call(user, 'sendCode', { phone }) // no resend limit for the test number
    await assert.rejects(call(user, 'bindPhone', { phone, code: '000000' }), (e) => e.code === 'CODE_INVALID')
    await call(user, 'bindPhone', { phone, code: '123456' })
    assert.equal(tables.users[user].phone, phone)
  }
  assert.equal(inbox[phone], undefined)
  assert.equal(Object.keys(tables.smsCodes).length, 0)
  const saved = { ...process.env }
  try {
    process.env.APP_ENV = 'prod'
    await call('r3', 'login')
    await assert.rejects(call('r3', 'sendCode', { phone }), (e) => e.code === 'INVALID')
    Object.assign(process.env, { TEST_PHONE: '13312345678', TEST_CODE: '654321' })
    await call('r3', 'sendCode', { phone: '13312345678' })
    await call('r3', 'bindPhone', { phone: '13312345678', code: '654321' })
    process.env.APP_ENV = ''
    process.env.TEST_PHONE = 'off'
    await call('r4', 'login')
    await assert.rejects(call('r4', 'sendCode', { phone }), (e) => e.code === 'INVALID')
  } finally {
    for (const k of ['APP_ENV', 'TEST_PHONE', 'TEST_CODE']) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
})
test('a phone binds to one WeChat account and drivers exist only after an application', async () => {
  const { call, verify, tables } = fixture()
  await call('a', 'login')
  await call('b', 'login')
  await verify('a', passengerPhone)
  await assert.rejects(verify('b', passengerPhone))
  await assert.rejects(call('b', 'apply', { name: '张三', plate: '吉H12345', model: '捷达' }), (e) => e.code === 'PHONE_REQUIRED')
  await assert.rejects(call('a', 'apply', { name: '张三', plate: 'bad', model: '捷达' }), (e) => e.code === 'INVALID')
  await call('a', 'apply', { name: '张三', plate: '吉H12345', model: '捷达' })
  await assert.rejects(call('a', 'apply', { name: '张三', plate: '吉H12345', model: '捷达' }))
  const session = await call('a', 'login')
  assert.equal(session.driver, null)
  assert.equal(session.application.status, 'pending')
  await assert.rejects(call('a', 'duty', { online: true, location: Place }))
  const id = tables.users.a.applicationId
  Object.assign(tables.drivers[id], { status: 'rejected', reason: '车牌照片不清晰' })
  assert.equal((await call('a', 'login')).application.reason, '车牌照片不清晰')
  await call('a', 'apply', { name: '张三', plate: '吉H54321', model: '捷达' })
  assert.equal(tables.drivers[id].status, 'pending')
})
test('account deletion erases personal data, waits for active trips and cannot lift a ban', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'delete-001', subscribed: false })
  await call('p', 'feedback', { content: '很好' })
  await assert.rejects(call('p', 'deleteAccount'), { code: 'ACTIVE_ORDER' })
  await call('d', 'accept', { id, location: Place })
  await assert.rejects(call('d', 'deleteAccount'), { code: 'ACTIVE_ORDER' })
  await call('d', 'arrive', { id })
  await call('d', 'complete', { id })
  await call('p', 'deleteAccount')
  assert.equal(tables.users.p, undefined)
  assert.equal(tables.orders[id].passengerPhone, '')
  assert.equal(tables.orders[id].passengerOpenid, '')
  assert.ok(Object.values(tables.feedback).every((f) => f.openid === ''))
  // Signing in again starts a fresh, unverified account; the old phone is free to bind.
  assert.equal((await call('p', 'login')).verified, false)
  await call('d', 'duty', { online: false })
  const driverId = tables.users.d.driverId
  await call('d', 'deleteAccount')
  assert.equal(tables.drivers[driverId].status, 'deleted')
  assert.equal(tables.drivers[driverId].phone, '')
  assert.equal(tables.drivers[driverId].boundOpenid, '')
  // A banned passenger keeps the ban after deleting.
  await verify('b', '13700000000')
  tables.users.b.status = 'blocked'
  await call('b', 'deleteAccount')
  assert.equal(tables.users.b.status, 'blocked')
  assert.equal(tables.users.b.phone, '')
  await assert.rejects(call('b', 'sendCode', { phone: '13700000000' }))
})
