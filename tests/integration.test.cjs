process.env.TERMS_VERSION = 'v1'
const test = require('node:test')
const assert = require('node:assert/strict')
process.env.APP_ENV = 'dev'
process.env.SMS_CODE_SECRET = 'fixture-secret-0123456789'
const { route, sweep } = require('../backend/cloudfunctions/orders')
const { distance } = require('../backend/cloudfunctions/orders/shared/dispatch')
const Place = { name: '模拟上车点', latitude: 42, longitude: 129 }
const driverPhone = '13900000000'
const passengerPhone = '13800000000'
// Every application carries papers: five photos and four end dates a year ahead.
const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
const papers = {
  seats: 5,
  photos: Object.fromEntries(
    ['idCard', 'license', 'vehicleLicense', 'vehiclePhoto', 'face'].map((k) => [
      k,
      'cloud://env/papers/' + k + '.jpg',
    ]),
  ),
  expiry: { license: nextYear, vehicleLicense: nextYear, permit: nextYear, insurance: nextYear },
}

test.beforeEach((t) => {
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.ok(url.startsWith('https://storage.test/'))
    assert.equal(options.headers.Range, 'bytes=0-0')
    assert.equal(options.redirect, 'error')
    return new Response('x', { status: 206 })
  })
})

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
    declines: {},
    driverBlocks: {},
    ratings: {},
    tickets: {},
    alerts: {},
    areas: {},
    spots: {},
    announcements: {},
    dictionary: {},
    appVersions: {},
    staffRoles: {},
    adminLogins: {},
    blacklist: {},
    recordings: {},
    maintenanceJobs: {},
    uploads: {},
    confirmedUploads: {},
    retiredBindings: {},
    deletionLog: {},
  }
  const messages = []
  const wechat = {
    getTempFileURL: async ({ fileList }) => ({
      fileList: fileList.map(({ fileID }) => ({
        fileID,
        status: 0,
        tempFileURL: 'https://storage.test/' + fileID,
      })),
    }),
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
      before:
        ({ createdAt, id }) =>
        (row) =>
          row.createdAt < createdAt || (row.createdAt === createdAt && row._id < id),
      gt: (x) => (y) => y > x,
      in: (values) => (y) => values.includes(y),
      contains: (text) => (y) => typeof y === 'string' && y.includes(text),
      range: (lo, hi) => (y) => y >= lo && y < hi,
    },
    runTransaction: async (fn) => fn(db),
    read: async (t, id) => structuredClone(tables[t][id] || null),
    advisory: async () => undefined,
    eraseDriverPosts: async () => {},
    async eraseDriverSos(driverId, uid) {
      assert.equal(tables.drivers[driverId].boundOpenid, uid)
    },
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
    async anonymize(target, ids, uid) {
      const [table, field] = {
        orders: ['orders', 'passengerOpenid'],
        feedback: ['feedback', 'openid'],
        ratings: ['ratings', 'passengerOpenid'],
        tickets: ['tickets', 'fromOpenid'],
        ticketsAbout: ['tickets', 'passengerOpenid'],
        alerts: ['alerts', 'passengerOpenid'],
      }[target]
      for (const id of ids) {
        const row = tables[table][id]
        if (row[field] !== uid) continue
        row[field] = ''
        if (target === 'orders')
          Object.assign(row, { passengerPhone: '', note: null, route: null, pickupAddress: '已注销' })
        if (target === 'feedback' || target === 'tickets') row.content = '已注销'
        if (target === 'ratings') row.comment = ''
      }
    },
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
        .slice(offset, limit === null ? undefined : offset + limit)
        .map((r) => (fields ? Object.fromEntries(fields.map((k) => [k, r[k]])) : r))
    },
    candidates: async (point, radius, cutoff, exclude, uid) =>
      Object.values(tables.drivers)
        .filter(
          (d) =>
            d.boundOpenid !== uid &&
            d.online &&
            !exclude.includes(d._id) &&
            tables.driverPresence[d._id]?.lastSeenAt >= cutoff,
        )
        .map((d) => ({ ...d, meters: distance(point, tables.driverPresence[d._id].location) }))
        .filter((d) => d.meters <= radius),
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
  async function becomeDriver(user, phone, plate = '吉H12345') {
    await verify(user, phone)
    const photos = {}
    for (const [kind, id] of Object.entries(papers.photos)) {
      photos[kind] = user === 'd' ? id : id.replace('papers/', 'papers/' + user + '-')
      await db.set('uploads', photos[kind], { owner: user, kind })
    }
    await call(user, 'apply', { name: '测试司机', plate, model: '测试车型', ...papers, photos })
    const id = tables.users[user].applicationId
    tables.drivers[id].status = 'active'
    Object.assign(tables.users[user], { role: 'driver', driverId: id })
  }
  return { db, tables, call, wechat, messages, verify, becomeDriver, inbox }
}
test('boarding after arrival holds both reservations until drop-off releases them and a policy update cannot strand a pickup', async () => {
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
  await assert.rejects(call('p', 'board', { id }))
  await assert.rejects(call('d', 'complete', { id }))
  // Boarding needs a confirmed arrival first.
  await assert.rejects(call('d', 'board', { id }), { code: 'STATE_CHANGED' })
  await call('d', 'arrive', { id, location: Place })
  await call('d', 'board', { id })
  assert.equal(tables.users.p.activeOrderId, id)
  assert.equal(tables.drivers[tables.users.d.driverId].activeOrderId, id)
  await assert.rejects(call('p', 'cancel', { id }))
  await call('d', 'complete', { id })
  await call('d', 'complete', { id })
  assert.equal(tables.orders[id].status, 'completed')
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
  await call('d', 'board', { id })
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
    const { isTestPhone } = require('../backend/cloudfunctions/orders/account/sms')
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
    call('b', 'apply', { name: '张三', plate: '吉H12345', model: '捷达', ...papers }),
    (e) => e.code === 'PHONE_REQUIRED',
  )
  await assert.rejects(
    call('a', 'apply', { name: '张三', plate: 'bad', model: '捷达', ...papers }),
    (e) => e.code === 'INVALID',
  )
  for (const [kind, id] of Object.entries(papers.photos)) tables.uploads[id] = { _id: id, owner: 'a', kind }
  await call('a', 'apply', { name: '张三', plate: '吉H12345', model: '捷达', ...papers })
  await assert.rejects(call('a', 'apply', { name: '张三', plate: '吉H12345', model: '捷达', ...papers }))
  const session = await call('a', 'login')
  assert.equal(session.driver, null)
  assert.equal(session.application.status, 'pending')
  await assert.rejects(call('a', 'duty', { online: true, location: Place }))
  const id = tables.users.a.applicationId
  Object.assign(tables.drivers[id], { status: 'rejected', reason: '车牌照片不清晰' })
  assert.equal((await call('a', 'login')).application.reason, '车牌照片不清晰')
  await call('a', 'apply', { name: '张三', plate: '吉H54321', model: '捷达', ...papers })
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
  await call('d', 'board', { id })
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
  // Reinstated by staff and bound again, it counts as a new account: a restore replays old deletions only
  // on accounts created before them.
  const deletedAt = tables.users.b.deletedAt
  tables.users.b.status = 'active'
  await verify('b', '13600000077')
  assert.ok(tables.users.b.createdAt >= deletedAt)
  assert.equal(tables.users.b.deletedAt, null)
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
  await require('../backend/cloudfunctions/orders/account/deletion').finishDeletion(db, 'p', token)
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

test('Tencent SMS signs the request, needs an Ok status and never logs the phone', async (t) => {
  const { tencentAuthorization } = require('../backend/cloudfunctions/orders/account/sms')
  // Expected value computed independently from Tencent's documented TC3-HMAC-SHA256 steps.
  assert.equal(
    tencentAuthorization('fixture-id', 'fixture-key', 1551113065, '{"a":1}'),
    'TC3-HMAC-SHA256 Credential=fixture-id/2019-02-25/sms/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=11e2227b2a771b4b965910f84bf6104235c64dc1677a9058a11d7c52cab68418',
  )
  const { db, call, tables } = fixture()
  const settings = {
    SMS_PROVIDER: 'tencent',
    SMS_SECRET_ID: 'fixture-id',
    SMS_SECRET_KEY: 'fixture-key',
    SMS_SDK_APP_ID: '1400006666',
    SMS_SIGN_NAME: '测试签名',
    SMS_TEMPLATE_ID: '1110',
  }
  const saved = { ...process.env }
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })
  Object.assign(process.env, settings)
  let sent
  let reply = { SendStatusSet: [{ Code: 'Ok' }] }
  const post = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://sms.tencentcloudapi.com/')
    const { headers, body } = options
    assert.equal(headers['X-TC-Action'], 'SendSms')
    assert.equal(headers['X-TC-Region'], 'ap-guangzhou')
    assert.equal(
      headers.Authorization,
      tencentAuthorization('fixture-id', 'fixture-key', Number(headers['X-TC-Timestamp']), body),
    )
    sent = JSON.parse(body)
    return Response.json({ Response: { ...reply, RequestId: 'r' } })
  })
  const logs = t.mock.method(console, 'error', () => {})
  const request = (user, phone) =>
    route(db, user, { action: 'sendCode', agreed: true, termsVersion: 'v1', phone })
  await call('p', 'login')
  await request('p', passengerPhone)
  assert.deepEqual(sent, {
    PhoneNumberSet: ['+86' + passengerPhone],
    SmsSdkAppId: '1400006666',
    SignName: '测试签名',
    TemplateId: '1110',
    TemplateParamSet: sent.TemplateParamSet,
  })
  await call('p', 'bindPhone', { phone: passengerPhone, code: sent.TemplateParamSet[0] })

  await call('d', 'login')
  const failures = [
    [
      { SendStatusSet: [{ Code: 'LimitExceeded.PhoneNumberDailyLimit', Message: driverPhone }] },
      'LimitExceeded.PhoneNumberDailyLimit',
    ],
    [
      { Error: { Code: 'AuthFailure.SignatureFailure', Message: driverPhone } },
      'AuthFailure.SignatureFailure',
    ],
    [{ SendStatusSet: [] }, 'TencentSmsError'],
  ]
  for (const [answer, reason] of failures) {
    reply = answer
    await assert.rejects(request('d', driverPhone), { code: 'INTERNAL' })
    assert.equal(tables.smsCodes.d.hash, undefined)
    const line = logs.mock.calls.at(-1).arguments[0]
    assert.equal(JSON.parse(line).reason, reason)
    assert.equal(line.includes(driverPhone), false)
    tables.smsCodes.d.sentAt -= 61000
    for (const row of Object.values(tables.smsPhones)) row.sentAt -= 61000
  }
  const attempts = post.mock.callCount()
  delete process.env.SMS_SIGN_NAME
  await assert.rejects(request('d', driverPhone), { code: 'NOT_CONFIGURED' })
  assert.equal(post.mock.callCount(), attempts)
})

test('admin exports preserve filters and order across concurrent inserts', async (t) => {
  const { db, tables } = fixture()
  const { issue } = require('../backend/cloudfunctions/admin/core/policy')
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  const bcrypt = require('../backend/cloudfunctions/admin/node_modules/bcryptjs')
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
  // Each exported page is audited.
  assert.equal(Object.keys(tables.adminLogs).length, 2)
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
const { retryNotifications } = require('../backend/cloudfunctions/orders/notify/notifications')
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
  const { issue } = require('../backend/cloudfunctions/admin/core/policy')
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  const bcrypt = require('../backend/cloudfunctions/admin/node_modules/bcryptjs')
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

test('cleanup respects batch boundaries and unrelated identities, and erases what the person wrote', async () => {
  const { db, tables } = fixture()
  const { finishDeletion } = require('../backend/cloudfunctions/orders/account/deletion')
  tables.users.old = { status: 'deleting', token: 'first' }
  for (let i = 0; i < 41; i++) {
    const _id = String(i)
    tables.orders[_id] = { _id, passengerOpenid: 'old', passengerPhone, status: 'expired' }
  }
  tables.feedback.one = { _id: 'one', openid: 'old', content: '我的电话 13800000000' }
  tables.ratings.r = { _id: 'r', passengerOpenid: 'old', comment: '司机很好', stars: 5 }
  tables.tickets.t = { _id: 't', fromOpenid: 'old', content: '投诉内容', category: '绕路' }
  tables.tickets.u = { _id: 'u', fromOpenid: 'drv', passengerOpenid: 'old', content: '司机写的' }
  tables.alerts.a = { _id: 'a', passengerOpenid: 'old', detail: 'x', kind: 'sos' }
  tables.feedback.two = { _id: 'two', openid: 'another', content: 'unrelated' }
  await finishDeletion(db, 'old', 'first', 2)
  assert.equal(await db.count('orders', { passengerOpenid: 'old' }), 1)
  assert.equal(tables.feedback.one.openid, 'old')
  await finishDeletion(db, 'old', 'wrong')
  assert.equal(await db.count('orders', { passengerOpenid: 'old' }), 1)
  await finishDeletion(db, 'old', 'first')
  assert.equal(tables.users.old, undefined)
  assert.equal(await db.count('orders', { passengerOpenid: '', passengerPhone: '', status: 'expired' }), 41)
  assert.deepEqual(tables.feedback.one, { _id: 'one', openid: '', content: '已注销' })
  assert.deepEqual(tables.ratings.r, { _id: 'r', passengerOpenid: '', comment: '', stars: 5 })
  assert.equal(tables.tickets.t.content, '已注销')
  assert.equal(tables.tickets.t.category, '绕路')
  assert.deepEqual(tables.tickets.u, {
    _id: 'u',
    fromOpenid: 'drv',
    passengerOpenid: '',
    content: '司机写的',
  })
  assert.equal(tables.alerts.a.passengerOpenid, '')
  assert.equal(tables.orders['0'].pickupAddress, '已注销')
  assert.equal(tables.feedback.two.openid, 'another')
})

test('cleanup issues one parameterized update per nonempty batch', async () => {
  const { repository } = require('../backend/cloudfunctions/orders/shared/postgres/index.cjs')
  const statements = []
  const repo = repository({ query: async (sql, params) => statements.push({ sql, params }) })
  const ids = Array.from({ length: 20 }, (_, i) => 'row-' + i)
  await repo.anonymize('orders', ids, 'owner')
  await repo.anonymize('feedback', [], 'owner')
  await assert.rejects(repo.anonymize('users', ids, 'owner'))
  assert.equal(statements.length, 1)
  assert.deepEqual(statements[0].params, ['owner', ids])
  assert.ok(!statements[0].sql.includes('owner'))
  // The trip keeps its fare but loses the free text, route, share link and exact places.
  for (const column of ['note=NULL', 'route=NULL', '"shareToken"=NULL', '"privacyNumber"=NULL', 'round('])
    assert.ok(statements[0].sql.includes(column), column)
  for (const target of ['ratings', 'tickets', 'ticketsAbout', 'alerts'])
    await repo.anonymize(target, ['row-0'], 'owner')
  assert.equal(statements.length, 5)
})

// Staff login for the in-memory fixture. Returns a bearer header for handleAdmin.
async function staffAuth(t, tables, staffRole = 'owner') {
  const { issue } = require('../backend/cloudfunctions/admin/core/policy')
  const bcrypt = require('../backend/cloudfunctions/admin/node_modules/bcryptjs')
  const saved = process.env.ADMIN_TOKEN_SECRET
  process.env.ADMIN_TOKEN_SECRET = 'local-unit-test-secret-never-used-on-cloud'
  t.after(() => {
    if (saved === undefined) delete process.env.ADMIN_TOKEN_SECRET
    else process.env.ADMIN_TOKEN_SECRET = saved
  })
  const admin = { _id: 'a', staffRole, passwordHash: await bcrypt.hash('local-test', 4) }
  tables.admins = { a: admin }
  tables.adminLogs ||= {}
  return 'Bearer ' + (await issue(admin, 'local-test'))
}

test('expired papers block going online and taking calls; reminders start 30 days ahead', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const id = tables.users.d.applicationId
  const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10)
  tables.drivers[id].expiry.insurance = soon
  const session = await call('d', 'login')
  assert.deepEqual(session.driver.papers, { expired: [], expiring: ['insurance'] })
  await call('d', 'duty', { online: true, location: Place })
  const { id: order } = await call('p', 'create', { pickup: Place, requestId: 'papers-expired' })
  tables.drivers[id].expiry.permit = '2020-01-01'
  await assert.rejects(call('d', 'accept', { id: order, location: Place }), { code: 'PAPERS_EXPIRED' })
  await assert.rejects(call('d', 'nearby', { location: Place }), { code: 'PAPERS_EXPIRED' })
  await call('d', 'duty', { online: false })
  await assert.rejects(call('d', 'duty', { online: true, location: Place }), { code: 'PAPERS_EXPIRED' })
  assert.equal(tables.orders[order].status, 'pending')
})

test('drivers edit photo and tags at once; vehicle and paper changes wait for staff review', async (t) => {
  const { db, call, tables, becomeDriver } = fixture()
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  const files = require('../backend/cloudfunctions/admin/core/files')
  files.useResolver(async (ids) => Object.fromEntries(ids.map((id) => [id, 'https://tmp/' + id.slice(-12)])))
  await becomeDriver('d', driverPhone)
  const id = tables.users.d.applicationId
  await db.set('uploads', 'cloud://env/papers/avatar.jpg', { owner: 'd', kind: 'avatar' })
  await db.set('uploads', 'cloud://env/papers/new-car.jpg', { owner: 'd', kind: 'vehiclePhoto' })
  await call('d', 'updateProfile', { avatar: 'cloud://env/papers/avatar.jpg', tags: ['不吸烟', '熟悉路线'] })
  await assert.rejects(call('d', 'updateProfile', { tags: ['不吸烟', '熟悉路线', '车内整洁', '可放行李'] }))
  await assert.rejects(call('d', 'updateProfile', { tags: ['随便写'] }))
  await assert.rejects(call('d', 'requestChange', {}), /没有变化/)
  const later = new Date(Date.now() + 700 * 86400000).toISOString().slice(0, 10)
  await call('d', 'requestChange', {
    plate: '吉H54321',
    seats: 7,
    photos: { insurance: 'cloud://env/x.jpg', vehiclePhoto: 'cloud://env/papers/new-car.jpg' },
    expiry: { insurance: later },
  })
  let profile = await call('d', 'profile')
  assert.equal(profile.plate, '吉H12345')
  assert.deepEqual(profile.tags, ['不吸烟', '熟悉路线'])
  assert.equal(profile.pending.plate, '吉H54321')
  // Unknown photo kinds are dropped rather than stored.
  assert.deepEqual(profile.pending.photos, ['vehiclePhoto'])

  const auth = await staffAuth(t, tables)
  const waiting = await handleAdmin(db, auth, { action: 'drivers', filter: { status: 'changes' } })
  assert.deepEqual(
    waiting.items.map((row) => row._id),
    [id],
  )
  const detail = await handleAdmin(db, auth, { action: 'driverDetail', id })
  assert.match(detail.photos.idCard, /^https:\/\/tmp\//)
  assert.match(detail.changes.photos.vehiclePhoto, /^https:\/\/tmp\//)
  assert.equal(detail.phone, '139****0000')
  await assert.rejects(handleAdmin(db, auth, { action: 'reviewChange', id, approve: false }))
  await handleAdmin(db, auth, { action: 'reviewChange', id, revision: detail.revision, approve: true })
  profile = await call('d', 'profile')
  assert.equal(profile.plate, '吉H54321')
  assert.equal(profile.seats, 7)
  assert.equal(profile.expiry.insurance, later)
  assert.equal(profile.pending, null)
  assert.equal(tables.drivers[id].photos.vehiclePhoto, 'cloud://env/papers/new-car.jpg')
  assert.equal(tables.drivers[id].photos.idCard, 'cloud://env/papers/idCard.jpg')

  await call('d', 'requestChange', { model: '丰田卡罗拉' })
  await handleAdmin(db, auth, {
    action: 'reviewChange',
    id,
    revision: tables.drivers[id].reviewRevision,
    approve: false,
    reason: '车型与行驶证不符',
  })
  profile = await call('d', 'profile')
  assert.equal(profile.model, '测试车型')
  assert.equal(profile.changeReason, '车型与行驶证不符')
  const logs = Object.values(tables.adminLogs).map((row) => row.action)
  assert.ok(logs.includes('reviewChange') && logs.includes('driverDetail'))
  // Viewers cannot see papers.
  const viewer = await staffAuth(t, tables, 'viewer')
  await assert.rejects(handleAdmin(db, viewer, { action: 'driverDetail', id }), /无权/)
})

test('a driver on a break keeps reporting location but leaves the dispatch pool', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const id = tables.users.d.applicationId
  await assert.rejects(call('d', 'pause', { paused: true }), { code: 'STATE_CHANGED' })
  await call('d', 'duty', { online: true, location: Place })
  await call('d', 'pause', { paused: true })
  assert.equal((await call('d', 'login')).driver.paused, true)
  assert.equal(tables.driverPresence[id].online, false)
  assert.equal((await call('p', 'availability', { location: Place })).available, 0)
  const { id: order } = await call('p', 'create', { pickup: Place, requestId: 'driver-on-break' })
  assert.deepEqual(await call('d', 'nearby', { location: Place }), [])
  await assert.rejects(call('d', 'accept', { id: order, location: Place }), { code: 'OUT_OF_RANGE' })
  await call('d', 'report', { location: { ...Place, latitude: 42.001 } })
  assert.equal(tables.driverPresence[id].online, false)
  await call('d', 'pause', { paused: false })
  assert.equal((await call('d', 'nearby', { location: Place })).length, 1)
  await call('d', 'accept', { id: order, location: Place })
  await assert.rejects(call('d', 'pause', { paused: true }), { code: 'ACTIVE_ORDER' })
  // Going off duty always clears the break.
  tables.drivers[id].paused = true
  await call('d', 'cancel', { id: order, reason: '车辆故障' })
  await call('d', 'duty', { online: false })
  assert.equal(tables.drivers[id].paused, false)
})

test('a metered trip ends with extras, then a rating and a complaint reach the driver score, and an appeal restores it', async (t) => {
  const { db, call, tables, verify, becomeDriver } = fixture()
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const driverId = tables.users.d.driverId
  await call('d', 'duty', { online: true, location: Place })
  const destination = { name: '火车站', latitude: Place.latitude + 0.02, longitude: Place.longitude }
  const { id } = await call('p', 'create', {
    pickup: Place,
    destination,
    requestId: 'metered-trip-1',
    note: '南门等',
  })
  const offers = await call('d', 'nearby', { location: Place })
  assert.equal(offers[0].note, '南门等')
  assert.ok(offers[0].estimate.fare > 0, 'offers carry the estimated fare')
  await call('d', 'accept', { id, location: Place })
  await assert.rejects(call('d', 'complete', { id }), { code: 'STATE_CHANGED' })
  await call('d', 'arrive', { id, location: Place })
  await call('d', 'board', { id })
  await assert.rejects(call('p', 'cancel', { id }), { code: 'STATE_CHANGED' })
  await assert.rejects(call('d', 'complete', { id, extras: [{ amount: 500, reason: '小费' }] }))
  const reasons = Array.from({ length: 20 }, (_, i) => '附加费' + i)
  tables.dictionary.extraReasons = { _id: 'extraReasons', items: reasons }
  const extras = reasons.map((reason) => ({ amount: 500, reason }))
  const tooMany = [...extras, extras[0]].map(({ reason }) => ({ reason, amount: 100 }))
  await assert.rejects(call('d', 'complete', { id, extras: tooMany }), { code: 'INVALID' })
  await assert.rejects(
    call('d', 'complete', { id, extras: [{ ...extras[0], amount: 501 }, ...extras.slice(1)] }),
  )
  await call('d', 'complete', { id, extras })
  const done = await call('p', 'get', { id })
  assert.equal(done.status, 'completed')
  assert.equal(done.trip.fare.lines.filter((l) => l.kind === 'extra' && l.amount === 500).length, 20)
  assert.ok(done.trip.fare.total >= 800 + 10000)

  await assert.rejects(call('p', 'rate', { id, stars: 6, tags: [], comment: '' }))
  tables.dictionary.ratingTags = { _id: 'ratingTags', items: ['平稳'] }
  await call('p', 'rate', { id, stars: 4, tags: ['平稳'], comment: '' })
  // A repeated rating (a retried tap) is accepted but counted once.
  await call('p', 'rate', { id, stars: 5, tags: [], comment: '' })
  assert.equal(Object.keys(tables.ratings).length, 1)
  // The order has no service area, so the ticket takes the driver's (without the PostgreSQL trigger).
  tables.drivers[driverId].areaId = 'area-1'
  const { ticketId } = await call('p', 'complain', { id, category: '绕路', content: '明显绕了一段路' })
  assert.equal(tables.tickets[ticketId].areaId, 'area-1')
  assert.equal((await call('p', 'get', { id })).complained, true)
  assert.deepEqual(await call('p', 'complain', { id, category: '绕路', content: '另一次提交' }), {
    ticketId,
    duplicate: true,
  })

  const auth = await staffAuth(t, tables)
  const before = (await handleAdmin(db, auth, { action: 'driverDetail', id: driverId })).score
  await handleAdmin(db, auth, { action: 'assignTicket', id: ticketId, assignee: 'a' })
  await handleAdmin(db, auth, {
    action: 'resolveTicket',
    id: ticketId,
    fault: 'driver',
    resolution: '核实绕路',
    deduction: 5,
    compensation: 300,
  })
  const after = (await handleAdmin(db, auth, { action: 'driverDetail', id: driverId })).score
  assert.equal(after, before - 5)
  const mine = await call('d', 'tickets', {})
  const complaint = mine.find((x) => x.id === ticketId)
  assert.equal(complaint.canAppeal, true)
  const { ticketId: appealId } = await call('d', 'appeal', {
    ticketId,
    content: '乘客要求走高速，有通话为证',
  })
  assert.equal(tables.tickets[appealId].areaId, 'area-1')
  await handleAdmin(db, auth, {
    action: 'resolveTicket',
    id: appealId,
    overturn: true,
    resolution: '申诉成立',
  })
  assert.equal((await handleAdmin(db, auth, { action: 'driverDetail', id: driverId })).score, before)
  const ratings = await call('d', 'ratings', {})
  assert.equal(ratings[0].stars, 4)
  // 25 more ratings, three sharing one millisecond across the page boundary.
  for (let i = 0; i < 25; i++)
    tables.ratings['r' + String(i).padStart(2, '0')] = {
      _id: 'r' + String(i).padStart(2, '0'),
      driverId,
      stars: 5,
      tags: [],
      comment: String(i),
      createdAt: i < 17 ? 1000 - i : i < 20 ? 900 : 800 - i,
    }
  const first = await call('d', 'ratings', {})
  assert.equal(first.length, 20)
  assert.ok(
    first.every((r) => !r.id.includes('r')),
    'ids never carry the order or rating id',
  )
  const last = first.at(-1)
  const next = await call('d', 'ratings', { before: { createdAt: last.createdAt, id: last.id } })
  const ids = [...first, ...next].map((r) => r.id)
  assert.equal(new Set(ids).size, 26)
  assert.equal(first.length + next.length, 26)
  // The repeated first page gives the same ids.
  assert.deepEqual(
    (await call('d', 'ratings', {})).map((r) => r.id),
    first.map((r) => r.id),
  )
  // Installed clients still page with a bare createdAt.
  assert.ok((await call('d', 'ratings', { before: 900 })).every((r) => r.createdAt < 900))
  await assert.rejects(call('d', 'ratings', { before: { createdAt: 5, id: '6-0' } }), { code: 'INVALID' })
})

test('banning needs a second confirmation, blacklists the phone and plate, and roles limit what staff see', async (t) => {
  const { db, call, tables, verify, becomeDriver } = fixture()
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const driverId = tables.users.d.driverId
  const auth = await staffAuth(t, tables)
  await assert.rejects(handleAdmin(db, auth, { action: 'banDriver', id: driverId, reason: '多次投诉' }))
  await handleAdmin(db, auth, { action: 'banDriver', id: driverId, reason: '多次投诉', confirmed: true })
  assert.equal(tables.drivers[driverId].status, 'banned')
  assert.ok(Object.keys(tables.blacklist).some((k) => k.startsWith('plate:')))
  await verify('x', '13900009999')
  await assert.rejects(
    call('x', 'apply', { name: '另一个人', plate: '吉H12345', model: '测试车型', ...papers }),
    /黑名单|不能申请|无法申请/,
  )

  await handleAdmin(db, auth, {
    action: 'saveRole',
    id: 'night',
    name: '夜班客服',
    permissions: ['dashboard', 'orders'],
    scope: [],
  })
  const night = await staffAuth(t, tables, 'night')
  await handleAdmin(db, night, { action: 'orders', filter: {} })
  await assert.rejects(handleAdmin(db, night, { action: 'drivers', filter: {} }), /无权/)
  await assert.rejects(handleAdmin(db, night, { action: 'exportOrders', filter: {} }), /无权/)
})

test('a trip share link is owner-only, stable, hides numbers and stops working when it expires', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await verify('x', '13700000000')
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'share-trip-1' })
  // Nothing to share until a driver has accepted.
  await assert.rejects(call('p', 'share', { id }), { code: 'STATE_CHANGED' })
  await call('d', 'accept', { id, location: Place })
  // Only the passenger of the order can share it.
  await assert.rejects(call('x', 'share', { id }), { code: 'INVALID' })
  const { token } = await call('p', 'share', { id })
  assert.match(token, /^[A-Za-z0-9_-]{16,64}$/)
  // A retried tap returns the same link instead of invalidating the one already sent.
  assert.equal((await call('p', 'share', { id })).token, token)
  const view = await call('x', 'shared', { token })
  assert.equal(view.status, 'accepted')
  assert.match(view.driver, /师傅$/)
  assert.ok(view.location)
  const live = tables.driverPresence[tables.orders[id].driverId]
  live.activeOrderId = 'another-trip'
  assert.equal((await call('x', 'shared', { token })).location, null)
  live.activeOrderId = id
  const text = JSON.stringify(view)
  for (const phone of [passengerPhone, driverPhone]) assert.ok(!text.includes(phone))
  assert.ok(!('route' in view))
  await assert.rejects(call('x', 'shared', { token: 'A'.repeat(24) }), { code: 'STATE_CHANGED' })
  tables.orders[id].shareUntil = Date.now() - 1
  await assert.rejects(call('x', 'shared', { token }), { code: 'STATE_CHANGED' })
  // Sharing again after expiry issues a fresh link.
  assert.notEqual((await call('p', 'share', { id })).token, token)
})

test('a breakdown hands the call to another driver, at most twice, and keeps the passenger waiting', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  const drivers = ['d1', 'd2', 'd3']
  for (const [i, uid] of drivers.entries()) {
    await becomeDriver(uid, '1390000000' + i, '吉H1234' + i)
    await call(uid, 'duty', { online: true, location: Place })
  }
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'breakdown-1' })
  for (const [i, uid] of drivers.entries()) {
    await call(uid, 'accept', { id, location: Place })
    const result = await call(uid, 'cancel', { id, reason: '车辆故障' })
    const driverId = tables.users[uid].driverId
    assert.equal(tables.drivers[driverId].activeOrderId, '')
    if (i < 2) {
      // Handed back: the passenger keeps the booking and is told a new driver is being found.
      assert.equal(result.status, 'pending')
      assert.equal(tables.users.p.activeOrderId, id)
      assert.equal((await call('p', 'get', { id })).redispatched, true)
      assert.equal(tables.orders[id].redispatches, i + 1)
      // The same driver is never offered the call again.
      await assert.rejects(call(uid, 'accept', { id, location: Place }))
    } else {
      assert.equal(result.status, 'cancelled')
      assert.equal(tables.users.p.activeOrderId, '')
    }
  }
})

test('a driver confirms arrival only near the pickup and the passenger may cancel free for two minutes', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'arrive-near-1' })
  await call('d', 'accept', { id, location: Place })
  const accepted = await call('p', 'get', { id })
  assert.ok(accepted.freeCancelUntil > Date.now() && accepted.freeCancelUntil <= Date.now() + 120000)
  // About 450 m away: close enough to the last report to be believed, too far to have arrived.
  const far = { ...Place, latitude: Place.latitude + 0.004 }
  await assert.rejects(call('d', 'arrive', { id, location: far }), { code: 'OUT_OF_RANGE' })
  assert.equal(tables.orders[id].status, 'accepted')
  await call('d', 'arrive', { id, location: Place })
  assert.equal(tables.orders[id].status, 'arrived')
  await call('p', 'cancel', { id, reason: '叫错地点' })
  assert.equal(tables.orders[id].reason, '叫错地点')
})

test('after drop-off the passenger can reach the driver for 24 hours about a lost item', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'lost-item-1' })
  await call('d', 'accept', { id, location: Place })
  await call('d', 'arrive', { id, location: Place })
  await call('d', 'board', { id })
  await call('d', 'complete', { id })
  const done = await call('p', 'get', { id })
  assert.ok(done.contactUntil > Date.now())
  await call('p', 'contact', { id })
  tables.orders[id].completedAt = Date.now() - 25 * 3600000
  await assert.rejects(call('p', 'contact', { id }))
})

test('staff dispatch tools offer, extend and take back a call, and limited roles cannot change global rules', async (t) => {
  const { call, db, tables, verify, becomeDriver } = fixture()
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  await verify('p', passengerPhone)
  await becomeDriver('d1', driverPhone, '吉H12340')
  await becomeDriver('d2', '13900000001', '吉H12341')
  for (const uid of ['d1', 'd2']) await call(uid, 'duty', { online: true, location: Place })
  const auth = await staffAuth(t, tables)
  const admin = (action, input = {}) => handleAdmin(db, auth, { action, ...input })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'staff-tools-1' })
  let detail = await admin('orderDetail', { id })
  assert.equal(detail.canAssign, true)
  assert.equal(detail.canRequeue, false)
  const candidates = await admin('assignCandidates', { id })
  assert.deepEqual(candidates.map((c) => c.plate).sort(), ['吉H12340', '吉H12341'])
  const d1 = tables.users.d1.driverId
  tables.driverPresence[d1].location = { ...Place, latitude: 42.03 }
  await assert.rejects(admin('assignOrder', { id, driverId: d1 }), /不能接单/)
  tables.driverPresence[d1].location = Place
  await admin('assignOrder', { id, driverId: d1 })
  assert.equal(tables.orders[id].assignedTo, d1)
  const before = tables.orders[id].expiresAt
  await assert.rejects(admin('extendOrder', { id, minutes: 30 }))
  await admin('extendOrder', { id, minutes: 5 })
  assert.equal(tables.orders[id].expiresAt, before + 5 * 60000)
  await call('d1', 'accept', { id, location: Place })
  detail = await admin('orderDetail', { id })
  assert.equal(detail.canRequeue, true)
  await assert.rejects(admin('requeueOrder', { id, reason: '司机联系不上' }), /确认/)
  Object.assign(tables.orders[id], {
    privacyNumber: '17000000000',
    privacyBinding: 'old',
    privacyUntil: Date.now() + 3600000,
  })
  await admin('requeueOrder', { id, assignment: detail.assignment, reason: '司机联系不上', confirmed: true })
  assert.equal(tables.orders[id].status, 'pending')
  assert.equal(tables.users.p.activeOrderId, id)
  assert.equal(tables.drivers[d1].activeOrderId, '')
  await assert.rejects(call('d1', 'accept', { id, location: Place }))
  await call('d2', 'accept', { id, location: Place })
  assert.equal(tables.orders[id].privacyNumber, null)
  assert.equal(tables.orders[id].privacyBinding, null)
  await assert.rejects(
    admin('requeueOrder', { id, assignment: detail.assignment, reason: '司机联系不上', confirmed: true }),
    /已变化/,
  )
  assert.equal(tables.orders[id].driverId, tables.users.d2.driverId)
  // Badges: a role without the alerts section sees 0 there.
  tables.alerts.s = { _id: 's', kind: 'sos', handled: false, createdAt: Date.now() }
  assert.deepEqual(await admin('pendingCount'), { pending: 0, alerts: 1, sos: 1 })
  // An area-limited role may not change platform-wide rules or post outside its areas.
  tables.areas.n = { _id: 'n', name: '北区', kind: 'city', enabled: true, polygon: [] }
  tables.staffRoles.north = { _id: 'north', permissions: ['rules', 'announcements'], scope: ['n'] }
  tables.admins.a.staffRole = 'north'
  await assert.rejects(admin('saveRules', { dispatch: {}, fare: {} }), { status: 403 })
  await assert.rejects(
    admin('saveAnnouncement', { title: '通知', content: '全城', audience: 'all', areaId: '' }),
    /数据范围/,
  )
  await admin('saveAnnouncement', { title: '通知', content: '北区', audience: 'all', areaId: 'n' })
})

test('a running trip whose driver goes silent raises one alert and can be closed early', async (t) => {
  const { call, db, tables, verify, becomeDriver } = fixture()
  const { watchTrips } = require('../backend/cloudfunctions/orders/booking/trips')
  const { transact } = require('../backend/cloudfunctions/orders/core/repository')
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  await call('d', 'duty', { online: true, location: Place })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'silent-trip-1' })
  await call('d', 'accept', { id, location: Place })
  await call('d', 'arrive', { id, location: Place })
  await call('d', 'board', { id })
  const driverId = tables.users.d.driverId
  const silentSince = Date.now() - 11 * 60000
  tables.orders[id].boardedAt = silentSince
  tables.driverPresence[driverId].lastSeenAt = silentSince
  db.silentTrips = async (cutoff) =>
    Object.values(tables.orders)
      .filter(
        (o) =>
          o.status === 'riding' &&
          o.boardedAt <= cutoff &&
          (tables.driverPresence[o.driverId]?.lastSeenAt || 0) < cutoff &&
          (o.silentAlertAt || 0) < Math.max(tables.driverPresence[o.driverId]?.lastSeenAt || 0, o.boardedAt),
      )
      .map((o) => o._id)
  assert.equal((await watchTrips(db, transact)).silentTrips, 1)
  db.silentTrips = async () => [id] // a second watchdog took its snapshot before the first one committed
  assert.equal((await watchTrips(db, transact)).silentTrips, 0)
  const alerts = Object.values(tables.alerts).filter((a) => a.kind === 'silent')
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].orderId, id)
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  const auth = await staffAuth(t, tables)
  tables.admins.a.canResolveOrders = true
  const reads = t.mock.method(db, 'read')
  const detail = await handleAdmin(db, auth, { action: 'orderDetail', id })
  assert.ok(detail.silentMinutes >= 10)
  assert.equal(detail.canCloseTrip, true)
  assert.equal(reads.mock.calls.filter((c) => c.arguments[0] === 'driverPresence').length, 1)
  tables.driverPresence[driverId].lastSeenAt = Date.now()
  const fresh = await handleAdmin(db, auth, { action: 'orderDetail', id })
  assert.equal(fresh.silentMinutes, null)
  assert.equal(fresh.canCloseTrip, false)
})

test('staff search drivers by name, plate or phone and lists report a total', async (t) => {
  const { db, tables, becomeDriver } = fixture()
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  await becomeDriver('d1', driverPhone, '吉H12340')
  await becomeDriver('d2', '13900000001', '吉H12341')
  const auth = await staffAuth(t, tables)
  const list = (keyword) => handleAdmin(db, auth, { action: 'drivers', filter: { keyword } })
  assert.equal((await list('吉h12341')).items.length, 1)
  assert.equal((await list('13900000000')).items.length, 1)
  assert.equal((await list('测试司机')).items.length, 2)
  assert.equal((await list('不存在')).total, 0)
  assert.equal((await handleAdmin(db, auth, { action: 'drivers' })).total, 2)
})

test('only server-issued files of the right owner and kind may reach approval or storage', async (t) => {
  const { db, call, tables, becomeDriver, verify, wechat } = fixture()
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  await becomeDriver('d', driverPhone)
  await verify('p', passengerPhone)
  const id = tables.users.d.driverId
  const auth = await staffAuth(t, tables)
  const admin = (action, input = {}) => handleAdmin(db, auth, { action, id, ...input })
  const prior = process.env.PAPER_STORAGE_ROOT
  process.env.PAPER_STORAGE_ROOT = 'cloud://env.bucket'
  t.after(() => {
    if (prior) process.env.PAPER_STORAGE_ROOT = prior
    else delete process.env.PAPER_STORAGE_ROOT
  })
  const foreign = await call('p', 'reserveUpload', { kind: 'avatar' })
  const downloads = t.mock.method(wechat, 'getTempFileURL')
  assert.equal(foreign.fileID, 'cloud://env.bucket/' + foreign.cloudPath)
  await assert.rejects(call('d', 'updateProfile', { avatar: foreign.fileID }), { code: 'INVALID' })
  const { fileID } = await call('d', 'reserveUpload', { kind: 'face' })
  await assert.rejects(call('d', 'updateProfile', { avatar: fileID }), { code: 'INVALID' })
  await assert.rejects(call('d', 'requestChange', { photos: { face: 'cloud://other/papers/example.jpg' } }), {
    code: 'INVALID',
  })
  assert.equal(downloads.mock.callCount(), 0)
  const change = () => call('d', 'requestChange', { photos: { face: fileID } })
  global.fetch.mock.mockImplementationOnce(async () => new Response('missing', { status: 404 }))
  await assert.rejects(change(), { code: 'INVALID' })
  global.fetch.mock.mockImplementationOnce(async () => new Response(''))
  await assert.rejects(change(), { code: 'INVALID' })
  downloads.mock.mockImplementationOnce(async () => ({ fileList: [] }))
  await assert.rejects(change(), { code: 'INVALID' })
  global.fetch.mock.mockImplementationOnce(async () => {
    tables.uploads[fileID].deleting = true
    return new Response('photo')
  })
  await assert.rejects(change(), { code: 'INVALID' })
  tables.uploads[fileID].deleting = false
  assert.equal(tables.confirmedUploads[fileID], undefined)
  assert.equal(tables.drivers[id].changes, undefined)
  // A pending change from an older deployment has ownership but no evidence of upload.
  tables.drivers[id].changes = { photos: { face: fileID } }
  await assert.rejects(
    admin('reviewChange', { revision: tables.drivers[id].reviewRevision, approve: true }),
    /未确认/,
  )
  await call('d', 'requestChange', { seats: 4 })
  const old = await admin('driverDetail')
  tables.drivers[id].faceCheck = { passed: true }
  await call('d', 'requestChange', { seats: 1, photos: { face: fileID } })
  assert.ok(tables.confirmedUploads[fileID].confirmedAt)
  await assert.rejects(admin('reviewChange', { revision: old.revision, approve: true }), /已更新/)
  assert.equal(tables.drivers[id].seats, 5)
  const current = await admin('driverDetail')
  await admin('reviewChange', { revision: current.revision, approve: true })
  assert.equal(tables.drivers[id].faceCheck, null)
  tables.drivers[id].photos.face = foreign.fileID
  assert.equal((await admin('driverDetail')).photos.face, undefined)
  await call('d', 'deleteAccount')
  assert.equal(tables.uploads[foreign.fileID].owner, 'p')
  assert.equal(tables.uploads[fileID].deleting, true)
})

test('regional rules include area 201 and announcements are targeted before choosing the newest', async () => {
  const { tables, call, verify } = fixture()
  await verify('p', passengerPhone)
  const polygon = [
    [128.99, 41.99],
    [129.01, 41.99],
    [129.01, 42.01],
    [128.99, 42.01],
  ]
  for (let n = 0; n < 200; n++)
    tables.areas[n] = { _id: String(n), kind: 'city', enabled: true, polygon, name: 'city' }
  tables.areas.z = { _id: 'z', kind: 'blocked', enabled: true, name: '禁区', polygon }
  await assert.rejects(call('p', 'create', { pickup: Place, requestId: 'area-limit-201' }), /禁区/)
  delete tables.areas.z
  for (let n = 0; n < 21; n++)
    tables.announcements[n] = {
      _id: String(n),
      active: true,
      createdAt: n + 10,
      audience: 'driver',
      areaId: '',
      expiresAt: null,
      content: 'drivers',
    }
  tables.announcements.p = {
    _id: 'p',
    createdAt: 2,
    active: true,
    audience: 'passenger',
    areaId: '0',
    expiresAt: null,
    content: 'here',
  }
  tables.announcements.g = {
    _id: 'g',
    createdAt: 1,
    active: true,
    audience: 'all',
    areaId: '',
    expiresAt: null,
    content: 'global',
  }
  assert.equal((await call('p', 'login')).announcement, 'global')
  assert.equal((await call('p', 'availability', { location: Place })).announcement, 'here')
})

test('a delayed acceptance cannot mark a failed arrival notification sent', async (t) => {
  const { db, tables } = fixture()
  const { deliver } = require('../backend/cloudfunctions/orders/notify/notifications')
  for (const key of ['ACCEPT', 'ARRIVE']) {
    process.env[key + '_TEMPLATE_ID'] = key
    process.env[key + '_TEMPLATE_FIELDS'] = '{"thing1":"pickup"}'
    t.after(() => {
      delete process.env[key + '_TEMPLATE_ID']
      delete process.env[key + '_TEMPLATE_FIELDS']
    })
  }
  const blocked = Promise.withResolvers(),
    started = Promise.withResolvers()
  const cloud = {
    openapi: {
      subscribeMessage: {
        send: async ({ templateId }) => {
          if (templateId === 'ARRIVE') throw Error('failed')
          started.resolve()
          return blocked.promise
        },
      },
    },
  }
  tables.drivers.d = { _id: 'd', activeOrderId: 'a' }
  const order = (tables.orders.a = {
    _id: 'a',
    status: 'accepted',
    acceptedAt: Date.now(),
    passengerOpenid: 'p',
    driverId: 'd',
    notifyPending: true,
    notifyAttempts: 0,
    notifyEvent: 'accepted',
    pickupAddress: '广场',
  })
  const sent = deliver(cloud, db, 'a')
  await started.promise
  Object.assign(order, {
    notifyEvent: 'arrived',
    status: 'arrived',
    arrivedAt: Date.now(),
    notifyAttempts: 0,
    notifyAt: 0,
  })
  await assert.rejects(deliver(cloud, db, 'a'), /failed/)
  blocked.resolve()
  await sent
  assert.equal(order.notifySent, false)
  assert.equal(order.notifyPending, true)
})

test('staff can reach row 21 across alerts, tickets and announcements despite timestamp ties', async (t) => {
  const { db, tables } = fixture()
  const auth = await staffAuth(t, tables)
  const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
  for (const action of ['alerts', 'tickets', 'announcements']) {
    for (let n = 0; n < 21; n++) {
      const id = 'row' + String(n).padStart(2, '0')
      tables[action][id] = {
        _id: id,
        createdAt: 100,
        content: 'item',
        kind: action === 'alerts' ? 'sos' : 'complaint',
      }
    }
    const first = await handleAdmin(db, auth, { action })
    assert.equal(first.items.length, 20)
    const last = first.items.at(-1)
    const offsetPage = await handleAdmin(db, auth, { action, offset: 20 })
    assert.deepEqual(
      offsetPage.items.map((r) => r._id),
      ['row00'],
    )
    await assert.rejects(
      handleAdmin(db, auth, { action, offset: 20, before: { id: last._id, createdAt: last.createdAt } }),
      /分页参数无效/,
    )
    tables[action].new = { _id: 'new', createdAt: 101 }
    const second = await handleAdmin(db, auth, {
      action,
      before: { id: last._id, createdAt: last.createdAt },
    })
    assert.deepEqual(
      second.items.map((r) => r._id),
      ['row00'],
    )
    assert.equal(second.more, false)
  }
})

test('a delayed erasure replay cannot delete a later registration', async () => {
  const { db, tables } = fixture()
  tables.users.r = { _id: 'r', createdAt: 300, status: 'active' }
  const { deleteAccount } = require('../backend/cloudfunctions/orders/account/deletion')
  await deleteAccount(db, 'r', undefined, 200)
  assert.equal(tables.users.r.createdAt, 300)
})
test('driver history checks the binding, isolates passenger trips and scopes every cursor page', async () => {
  const { call, tables, verify, becomeDriver } = fixture()
  await verify('p', passengerPhone)
  await becomeDriver('d', driverPhone)
  const driverId = tables.users.d.driverId
  for (let n = 100; n <= 120; n++) {
    tables.orders[n] = { _id: String(n), passengerOpenid: 'p', driverId, createdAt: 10 }
  }
  tables.orders.other = { _id: 'other', passengerOpenid: 'd', driverId: 'other', createdAt: 9 }
  await assert.rejects(call('p', 'history', { driver: true, driverId }))
  const first = await call('d', 'history', { driver: true, driverId: 'other' })
  assert.equal(first.length, 20)
  const next = await call('d', 'history', { driver: true, before: { id: first.at(-1)._id, createdAt: 10 } })
  assert.deepEqual(
    next.map((o) => o._id),
    ['100'],
  )
  assert.deepEqual(
    (await call('d', 'history')).map((o) => o._id),
    ['other'],
  )
  tables.drivers[driverId].boundOpenid = 'p'
  await assert.rejects(call('d', 'history', { driver: true }), { code: 'DRIVER_REVOKED' })
})
