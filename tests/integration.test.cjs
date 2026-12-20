process.env.TERMS_VERSION = 'v1'
const test = require('node:test')
const assert = require('node:assert/strict')
process.env.APP_ENV = 'dev'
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
    smsBudget: {},
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    driverPresence: {},
    drivers: {},
    feedback: {},
  }
  const messages = []
  const wechat = {
    openapi: {
      subscribeMessage: { send: async (data) => messages.push(data) },
    },
  }
  function matches(row, query) {
    if (typeof query === 'function') return query(row)
    return Object.entries(query).every(([key, value]) =>
      typeof value === 'function' ? value(row[key]) : row[key] === value,
    )
  }
  const db = {
    point: ({ longitude, latitude }) => ({ longitude, latitude }),
    command: {
      and: (queries) => (row) => queries.every((query) => matches(row, query)),
      or: (queries) => (row) => queries.some((query) => matches(row, query)),
      lt: (x) => (y) => y < x,
      gte: (x) => (y) => y >= x,
      lte: (x) => (y) => y <= x,
      gt: (x) => (y) => y > x,
    },
    runTransaction: async (fn) => fn(db),
    read: async (t, id) => structuredClone(tables[t][id] || null),
    async anonymize(table, ids, uid) {
      const field = table === 'orders' ? 'passengerOpenid' : 'openid'
      for (const id of ids) {
        const row = tables[table][id]
        if (row[field] !== uid) continue
        row[field] = ''
        if (table === 'orders') row.passengerPhone = ''
      }
    },
    update: async (t, id, values) => Object.assign(tables[t][id], values),
    set: async (t, id, values) => {
      tables[t][id] = { ...values, _id: id }
    },
    remove: async (t, id) => {
      delete tables[t][id]
    },
    insert: async (t, values) => {
      const id = t + Object.keys(tables[t]).length
      await db.set(t, id, values)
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
        .slice(offset, offset + limit)
        .map((r) => (fields ? Object.fromEntries(fields.map((k) => [k, r[k]])) : r))
    },
    nearby: async (availability, point, radius, cutoff, uid) => {
      if (availability)
        return [
          {
            available: Object.values(tables.driverPresence).filter(
              (d) =>
                d.online &&
                !d.activeOrderId &&
                d.lastSeenAt >= cutoff &&
                distance(point, d.location) <= radius,
            ).length,
          },
        ]
      return Object.values(tables.orders)
        .filter((o) => o.status === 'pending' && o.expiresAt > cutoff && o.passengerOpenid !== uid)
        .map((o) => ({ ...o, meters: distance(point, o.pickup) }))
        .filter((o) => o.meters <= radius)
    },
  }
  const inbox = {}
  const sms = async (phone, code) => {
    inbox[phone] = code
  }
  const call = (user, action, fields = {}) =>
    route(db, user, { action, agreed: true, termsVersion: 'v1', ...fields }, wechat, sms)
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
  return { db, tables, call, wechat, messages, verify, becomeDriver, inbox }
}
test('direct boarding releases both reservations and a policy update cannot strand a pickup', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'direct-boarding' })
  await call('d', 'accept', { id, location: Place })
  for (const uid of ['p', 'd']) {
    tables.users[uid].termsVersion = 'old'
    assert.equal((await call(uid, 'login')).verified, true)
  }
  await assert.rejects(call('p', 'complete', { id }))
  await call('d', 'complete', { id })
  await call('d', 'complete', { id })
  assert.equal(tables.orders[id].status, 'completed')
  assert.equal(tables.orders[id].arrivedAt, undefined)
  assert.equal(tables.users.p.activeOrderId, '')
  assert.equal(tables.drivers[tables.users.d.driverId].activeOrderId, '')
  for (const uid of ['p', 'd']) assert.equal((await call(uid, 'login')).needsConsent, true)
})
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
    await assert.rejects(
      call('p', 'bindPhone', { phone: passengerPhone, code: wrong }),
      (e) => e.code === 'CODE_INVALID',
    )
  await assert.rejects(call('p', 'bindPhone', { phone: passengerPhone, code: inbox[passengerPhone] }))
  assert.equal(tables.users.p, undefined)
  await assert.rejects(call('another', 'sendCode', { phone: passengerPhone }), { code: 'RATE_LIMITED' })
  tables.smsCodes.p.sentAt -= 61000
  Object.values(tables.smsPhones)[0].sentAt -= 61000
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
    const { isTestPhone } = require('../cloudfunctions/orders/sms')
    assert.equal(isTestPhone('13312345678'), false)
    delete process.env.APP_ENV
    assert.equal(isTestPhone('13312345678'), false)
    process.env.APP_ENV = 'review'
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
test('consent and verified SMS are required before creating a WeChat user', async () => {
  const { call, tables, inbox } = fixture()
  await call('p', 'login')
  await assert.rejects(call('p', 'wechatPhone', { code: 'driver' }))
  await assert.rejects(call('p', 'sendCode', { phone: passengerPhone, agreed: false }))
  await call('p', 'sendCode', { phone: passengerPhone })
  const input = { phone: passengerPhone, code: inbox[passengerPhone] }
  await assert.rejects(call('p', 'bindPhone', { ...input, termsVersion: 'old' }))
  assert.equal(tables.users.p, undefined)
  await call('p', 'bindPhone', input)
  assert.ok(tables.users.p.acceptedAt)
  assert.equal(tables.users.p.termsVersion, 'v1')
  tables.users.p.termsVersion = 'old'
  assert.equal((await call('p', 'login')).needsConsent, true)
  await assert.rejects(call('p', 'create', { pickup: Place, requestId: 'old-terms' }), {
    code: 'TERMS_REQUIRED',
  })
  await assert.rejects(call('p', 'acceptTerms', { agreed: false }))
  await call('p', 'acceptTerms')
  assert.equal((await call('p', 'login')).verified, true)
})
test('a phone binds to one WeChat account and drivers exist only after an application', async () => {
  const { call, verify, tables } = fixture()
  await call('a', 'login')
  await call('b', 'login')
  await verify('a', passengerPhone)
  Object.values(tables.smsPhones)[0].sentAt -= 61000
  await assert.rejects(verify('b', passengerPhone), { code: 'INVALID' })
  await assert.rejects(
    call('b', 'apply', { name: '张三', plate: '吉H12345', model: '捷达' }),
    (e) => e.code === 'PHONE_REQUIRED',
  )
  await assert.rejects(
    call('a', 'apply', { name: '张三', plate: 'bad', model: '捷达' }),
    (e) => e.code === 'INVALID',
  )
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
  assert.equal(tables.drivers[driverId].phone, 'deleted:' + driverId)
  assert.equal(tables.drivers[driverId].plate, '')
  assert.equal(tables.drivers[driverId].location, undefined)
  assert.equal(tables.drivers[driverId].boundOpenid, '')
  // A banned passenger keeps the ban after deleting.
  await verify('b', '13700000000')
  tables.users.b.status = 'blocked'
  await call('b', 'deleteAccount')
  assert.equal(tables.users.b.status, 'blocked')
  assert.equal(tables.users.b.phone, '')
  await assert.rejects(call('b', 'sendCode', { phone: '13700000000' }))
})

test('history cursor survives new calls, equal timestamps and other passengers', async () => {
  const { call, tables, verify } = fixture()
  await verify('p', passengerPhone)
  for (let i = 0; i < 45; i++) {
    const id = String(100 + i)
    tables.orders[id] = { _id: id, passengerOpenid: 'p', createdAt: 10 }
  }
  const first = await call('p', 'history')
  tables.orders.new = { _id: 'new', passengerOpenid: 'p', createdAt: 11 }
  tables.orders.other = { _id: 'other', passengerOpenid: 'q', createdAt: 9 }
  const next = (last) => call('p', 'history', { before: { id: last._id, createdAt: last.createdAt } })
  const second = await next(first.at(-1))
  const third = await next(second.at(-1))
  assert.deepEqual(
    [...first, ...second, ...third].map((o) => o._id),
    Array.from({ length: 45 }, (_, i) => String(144 - i)),
  )
  await assert.rejects(call('p', 'history', { before: null }), { code: 'INVALID' })
})

test('consuming a challenge wipes the code and preserves both SMS limits', async () => {
  const { call, tables, verify, inbox } = fixture()
  await verify('p', passengerPhone)
  const quota = tables.smsCodes.p
  assert.equal(quota.hash, undefined)
  assert.equal(quota.phone, undefined)
  await assert.rejects(call('p', 'bindPhone', { phone: passengerPhone, code: inbox[passengerPhone] }), {
    code: 'CODE_INVALID',
  })
  await assert.rejects(call('p', 'sendCode', { phone: driverPhone }), { code: 'RATE_LIMITED' })
  quota.sentAt -= 61000
  quota.count = 10
  await assert.rejects(call('p', 'sendCode', { phone: driverPhone }), { code: 'RATE_LIMITED' })
})

test('one malformed order cannot strand the rest of a multi-page expiry queue', async () => {
  const { tables, db } = fixture()
  tables.orders.bad = { _id: 'bad', status: 'pending', expiresAt: 1 }
  for (let i = 0; i < 230; i++) {
    const id = 'ord' + i
    tables.users[id] = { activeOrderId: id }
    tables.orders[id] = { _id: id, passengerOpenid: id, pickup: Place, expiresAt: 2, status: 'pending' }
    tables.offers[id] = {}
  }
  const result = await sweep(db)
  assert.equal(result.failed, 1)
  assert.equal(result.checked, 231)
  assert.equal(Object.keys(tables.offers).length, 0)
  assert.ok(Object.values(tables.users).every((u) => !u.activeOrderId))
})

test('timer resumes an interrupted deletion and stale workers cannot erase a new account', async () => {
  const { call, tables, db, verify } = fixture()
  await verify('p', passengerPhone)
  for (let i = 0; i < 45; i++) {
    const id = 'feedback' + i
    tables.feedback[id] = { _id: id, openid: 'p', content: 'test' }
  }
  const tx = db.runTransaction
  let tries = 0
  db.runTransaction = async (fn) => {
    if (++tries === 3) throw Error('interrupted')
    return tx(fn)
  }
  await assert.rejects(call('p', 'deleteAccount'), /interrupted/)
  const { token } = tables.users.p
  assert.ok(token)
  await assert.rejects(call('p', 'feedback', { content: 'late' }))
  await sweep(db)
  assert.equal(tables.users.p, undefined)
  assert.ok(Object.values(tables.feedback).every((row) => !row.openid))
  await verify('p', driverPhone)
  await call('p', 'feedback', { content: 'new' })
  await require('../cloudfunctions/orders/deletion').finishDeletion(db, 'p', token)
  assert.equal(tables.feedback.feedback45.openid, 'p')
  assert.equal(tables.users.p.status, 'active')
})

test('gateway requires explicit acceptance and invalidates undelivered challenges', async (t) => {
  const { db, call, tables } = fixture()
  const saved = { ...process.env }
  t.after(() => {
    for (const key of ['SMS_PROVIDER', 'SMS_GATEWAY_URL', 'SMS_GATEWAY_TOKEN']) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })
  Object.assign(process.env, {
    SMS_PROVIDER: 'gateway',
    SMS_GATEWAY_URL: 'https://sms.example.invalid/send',
    SMS_GATEWAY_TOKEN: 'fixture',
  })
  let sent
  const post = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url.href, process.env.SMS_GATEWAY_URL)
    assert.equal(options.headers.Authorization, 'Bearer fixture')
    assert.equal(options.redirect, 'error')
    sent = JSON.parse(options.body)
    return Response.json({ accepted: sent.phone === passengerPhone })
  })
  await call('p', 'login')
  await route(db, 'p', { action: 'sendCode', agreed: true, termsVersion: 'v1', phone: passengerPhone })
  await call('p', 'bindPhone', sent)
  await call('d', 'login')
  await assert.rejects(
    route(db, 'd', { action: 'sendCode', agreed: true, termsVersion: 'v1', phone: driverPhone }),
    { code: 'INTERNAL' },
  )
  assert.equal(tables.smsCodes.d.hash, undefined)
  await assert.rejects(call('d', 'bindPhone', sent), { code: 'CODE_INVALID' })
  assert.equal(post.mock.callCount(), 2)
})

test('admin exports preserve filters and order across concurrent inserts', async (t) => {
  const { db, tables } = fixture()
  const { issue } = require('../cloudfunctions/admin/policy')
  const { handleAdmin } = require('../cloudfunctions/admin/service')
  const bcrypt = require('../cloudfunctions/admin/node_modules/bcryptjs')
  const saved = process.env.ADMIN_TOKEN_SECRET
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  t.after(() => {
    if (saved === undefined) delete process.env.ADMIN_TOKEN_SECRET
    else process.env.ADMIN_TOKEN_SECRET = saved
  })
  const admin = { _id: 'a', staffRole: 'owner', passwordHash: await bcrypt.hash('local-test', 4) }
  tables.admins = { a: admin }
  tables.adminLogs = {}
  const auth = 'Bearer ' + (await issue(admin, 'local-test'))
  for (let i = 0; i < 120; i++) {
    const id = String(100 + i)
    tables.orders[id] = { _id: id, createdAt: 10, status: 'completed', passengerPhone }
  }
  const page = (before) =>
    handleAdmin(db, auth, { action: 'exportOrders', filter: { status: 'completed' }, before })
  const first = await page()
  assert.equal(first.items.length, 100)
  const last = first.items.at(-1)
  tables.orders.new = { _id: 'new', createdAt: 11, status: 'completed' }
  tables.orders.cancelled = { _id: 'cancelled', createdAt: 9, status: 'cancelled' }
  const second = await page({ id: last._id, createdAt: last.createdAt })
  assert.equal(second.items.length, 20)
  assert.equal(new Set([...first.items, ...second.items].map((o) => o._id)).size, 120)
  assert.equal(Object.keys(tables.adminLogs).length, 1)
  assert.ok(second.items.every((row) => row.passengerPhone !== passengerPhone))
})

test('SMS verification and phone reservation roll back together when the final write fails', async () => {
  const { call, tables, db, inbox } = fixture()
  await call('p', 'login')
  await call('p', 'sendCode', { phone: passengerPhone })
  const input = { phone: passengerPhone, code: inbox[passengerPhone] }
  const run = db.runTransaction
  db.runTransaction = async (fn) => {
    const snapshot = structuredClone(tables)
    try {
      return await fn({
        ...db,
        set: async (table, id, values) => {
          if (table === 'users') throw Error('write failed')
          return db.set(table, id, values)
        },
      })
    } catch (error) {
      Object.assign(tables, snapshot)
      throw error
    }
  }
  await assert.rejects(call('p', 'bindPhone', input), /write failed/)
  db.runTransaction = run
  assert.ok(tables.smsCodes.p.hash)
  assert.equal(tables.users.p, undefined)
  assert.ok(!Object.values(tables.smsPhones)[0].boundTo)
  await call('p', 'bindPhone', input)
  assert.equal(tables.users.p.phone, passengerPhone)
})

test('feedback rate limit is per account and expires after a minute', async () => {
  const { call, tables, verify } = fixture()
  const submit = (uid) => call(uid, 'feedback', { content: 'test' })
  await verify('p', passengerPhone)
  await verify('q', driverPhone)
  for (let i = 0; i < 5; i++) await submit('p')
  await assert.rejects(submit('p'), { code: 'RATE_LIMITED' })
  await submit('q')
  tables.users.p.feedbackTimes[0] -= 61000
  await submit('p')
  assert.equal(Object.keys(tables.feedback).length, 7)
})

async function failedNotification(t) {
  const f = fixture()
  const { call, verify, becomeDriver, wechat } = f
  const env = { ACCEPT_TEMPLATE_ID: 'fixture', ACCEPT_TEMPLATE_FIELDS: '{"thing1":"plate"}' }
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
  }
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'retry-notify', subscribed: true })
  const send = wechat.openapi.subscribeMessage.send
  wechat.openapi.subscribeMessage.send = async () => {
    throw Error('offline')
  }
  assert.equal((await call('d', 'accept', { id, location: Place })).status, 'accepted')
  wechat.openapi.subscribeMessage.send = send
  return { ...f, id }
}
const { retryNotifications } = require('../cloudfunctions/orders/notifications')
test('a failed notification retries once due, without repeating acceptance', async (t) => {
  const { db, id, tables, call, wechat, messages } = await failedNotification(t)
  const order = tables.orders[id]
  assert.equal(order.notifyPending, true)
  await call('d', 'accept', { id, location: Place })
  await retryNotifications(wechat, db)
  assert.equal(messages.length, 0)
  order.notifyAt = 1
  await retryNotifications(wechat, db)
  await retryNotifications(wechat, db)
  assert.equal(messages.length, 1)
  assert.equal(order.notifyAttempts, 2)
  assert.equal(order.notifyPending, false)
  assert.equal(order.notifySent, true)
})
test('cancelled orders suppress retries and active trips survive settings loss on login', async (t) => {
  const { db, id, tables, call, wechat, messages } = await failedNotification(t)
  delete tables.settings.default
  assert.equal((await call('p', 'login')).passengerOrder, id)
  assert.equal((await call('d', 'login')).driverOrder, id)
  await call('p', 'cancel', { id })
  tables.orders[id].notifyAt = 1
  await retryNotifications(wechat, db)
  assert.equal(messages.length, 0)
  assert.equal(tables.orders[id].notifyPending, false)
})
test('notification retries stop after three attempts', async (t) => {
  const { db, id, tables, wechat } = await failedNotification(t)
  wechat.openapi.subscribeMessage.send = async () => {
    throw Error('offline')
  }
  const order = tables.orders[id]
  for (let i = 0; i < 5; i++) {
    order.notifyAt = 1
    await retryNotifications(wechat, db)
  }
  assert.equal(order.notifyPending, false)
  assert.equal(order.notifyAttempts, 3)
})

test('only authorized staff can release a verified overdue reservation and audit it once', async (t) => {
  const { db, tables, call, verify, becomeDriver } = fixture()
  const { issue } = require('../cloudfunctions/admin/policy')
  const { handleAdmin } = require('../cloudfunctions/admin/service')
  const bcrypt = require('../cloudfunctions/admin/node_modules/bcryptjs')
  const saved = process.env.ADMIN_TOKEN_SECRET
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  t.after(() => {
    if (saved === undefined) delete process.env.ADMIN_TOKEN_SECRET
    else process.env.ADMIN_TOKEN_SECRET = saved
  })
  const admin = { _id: 'a', staffRole: 'owner', passwordHash: await bcrypt.hash('local-test', 4) }
  tables.admins = { a: admin }
  tables.adminLogs = {}
  const auth = 'Bearer ' + (await issue(admin, 'local-test'))

  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const driverId = tables.users.d.driverId
  await call('d', 'duty', { online: true, location: Place })
  assert.equal(tables.drivers[driverId].location, undefined)
  assert.ok(tables.driverPresence[driverId].location)
  for (const status of ['accepted', 'arrived']) {
    const { id } = await call('p', 'create', { pickup: Place, requestId: 'recovery-' + status })
    await call('d', 'accept', { id, location: Place })
    if (status === 'arrived') await call('d', 'arrive', { id })
    const input = { id, action: 'resolvePickup', expectedStatus: status, reason: '双方确认' }
    admin.canResolveOrders = true
    await assert.rejects(handleAdmin(db, auth, input))
    tables.orders[id][status + 'At'] -= 31 * 60000
    admin.canResolveOrders = false
    await assert.rejects(handleAdmin(db, auth, input))
    admin.canResolveOrders = true
    await assert.rejects(handleAdmin(db, auth, { ...input, reason: ' ' }))
    await assert.rejects(handleAdmin(db, auth, { ...input, expectedStatus: 'completed' }))
    const list = await handleAdmin(db, auth, { action: 'orders', filter: { status: 'overdue' } })
    assert.equal(list.items[0]._id, id)
    assert.equal(tables.driverPresence[driverId].activeOrderId, id)
    await handleAdmin(db, auth, input)
    await assert.rejects(handleAdmin(db, auth, input))
    assert.equal(tables.users.p.activeOrderId, '')
    assert.equal(tables.drivers[driverId].activeOrderId, '')
    assert.equal(tables.driverPresence[driverId].activeOrderId, '')
    const detail = await call('p', 'get', { id })
    assert.equal(detail.cancelBy, 'admin')
    assert.notEqual(detail.reason, input.reason)
  }
  assert.equal(Object.keys(tables.adminLogs).length, 2)
  await call('d', 'duty', { online: false })
  assert.equal(tables.driverPresence[driverId], undefined)
})

test('cleanup respects batch boundaries, unrelated identities and historical content', async () => {
  const { db, tables } = fixture()
  const { finishDeletion } = require('../cloudfunctions/orders/deletion')
  tables.users.old = { status: 'deleting', token: 'first' }
  for (let i = 0; i < 41; i++) {
    const _id = String(i)
    tables.orders[_id] = { _id, passengerOpenid: 'old', passengerPhone, status: 'expired' }
  }
  tables.feedback.one = { _id: 'one', openid: 'old', content: 'retained' }
  tables.feedback.two = { _id: 'two', openid: 'another', content: 'unrelated' }
  await finishDeletion(db, 'old', 'first', 2)
  assert.equal(await db.count('orders', { passengerOpenid: 'old' }), 1)
  assert.equal(tables.feedback.one.openid, 'old')
  await finishDeletion(db, 'old', 'wrong')
  assert.equal(await db.count('orders', { passengerOpenid: 'old' }), 1)
  await finishDeletion(db, 'old', 'first')
  assert.equal(tables.users.old, undefined)
  assert.equal(await db.count('orders', { passengerOpenid: '', passengerPhone: '', status: 'expired' }), 41)
  assert.deepEqual(tables.feedback.one, { _id: 'one', openid: '', content: 'retained' })
  assert.equal(tables.feedback.two.openid, 'another')
})

test('cleanup issues one parameterized update per nonempty batch', async () => {
  const { repository } = require('../cloudfunctions/orders/postgres.cjs')
  const statements = []
  const repo = repository({ query: async (sql, params) => statements.push({ sql, params }) })
  const ids = Array.from({ length: 20 }, (_, i) => 'row-' + i)
  await repo.anonymize('orders', ids, 'owner')
  await repo.anonymize('feedback', [], 'owner')
  await assert.rejects(repo.anonymize('users', ids, 'owner'))
  assert.equal(statements.length, 1)
  assert.deepEqual(statements[0].params, ['owner', ids, ''])
  assert.ok(!statements[0].sql.includes('owner'))
})
