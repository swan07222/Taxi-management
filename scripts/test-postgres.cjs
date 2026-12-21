// Creates its own loopback-only cluster. Never connects to the configured application database.
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { createServer } = require('node:net')
const { connect } = require('../backend/cloudfunctions/orders/postgres.cjs')
const { route, sweep } = require('../backend/cloudfunctions/orders')
const { handleAdmin } = require('../backend/cloudfunctions/admin/service')
const bcrypt = require('../backend/cloudfunctions/admin/node_modules/bcryptjs')
const assert = require('node:assert/strict')
const windows = process.platform === 'win32'
const bin = process.env.PG_BIN || (windows ? 'C:/Program Files/PostgreSQL/16/bin' : '')
const run = (name, args, env = process.env) => {
  const result = spawnSync(path.join(bin, name + (windows ? '.exe' : '')), args, {
    env,
    windowsHide: true,
    stdio: name === 'pg_ctl' ? 'ignore' : 'pipe',
    encoding: 'utf8',
    timeout: 180000,
  })
  if (result.error) throw result.error
  if (result.status) throw Error(name + ' failed ' + result.status + ' ' + (result.stderr || ''))
}
const { once } = require('node:events')
const { WebSocket } = require('../backend/realtime/node_modules/ws')
const { start } = require('../backend/realtime/index.cjs')
const { ticket } = require('../backend/cloudfunctions/orders/realtime')
const ci = process.env.CI === 'true' && process.env.JDL_CI_DATABASE_URL
// This fixture deliberately holds one connection while exercising another.
process.env.PG_POOL_MAX = '4'
const diagnostic = fs.readFileSync('backend/database/check_dispatch.sql', 'utf8')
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

async function assertConsistent(db) {
  const result = (await db.pool.query(diagnostic)).rows[0]
  assert.ok(
    Object.values(result).every((n) => n === 0),
    JSON.stringify(result),
  )
}
// Only the disposable loopback cluster has a backup folder. No application
// credentials or production connection strings are passed to the CLI.
async function restoreDrill(db, url, folder, total) {
  const target = new URL(url)
  assert.equal(target.hostname, '127.0.0.1')
  const file = path.join(folder, 'test.dump')
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    PGHOST: target.hostname,
    PGPORT: target.port,
    PGUSER: target.username,
    PGPASSWORD: target.password,
  }
  run('pg_dump', ['-w', '-Fc', '-f', file, 'postgres'], env)
  await db.pool.query('CREATE DATABASE jdl_restore')
  run('pg_restore', ['-w', '--exit-on-error', '--single-transaction', '-d', 'jdl_restore', file], env)
  target.pathname = '/jdl_restore'
  const restored = connect(target.href, false)
  try {
    await assertConsistent(restored)
    assert.equal(await restored.count('orders', { status: 'pending' }), total)
    assert.equal(await restored.count('offers', {}), total)
    assert.equal((await restored.read('users', 'burst1')).activeOrderId, 'burst1')
    assert.ok(await restored.count('adminLogs', {}))
    assert.equal(await restored.count('drivers', {}), await db.count('drivers', {}))
    assert.equal(await restored.count('smsPhones', {}), await db.count('smsPhones', {}))
    assert.equal(
      (await restored.pool.query("SELECT has_table_privilege('jdl_live','jdl.users','SELECT') AS allowed"))
        .rows[0].allowed,
      false,
    )
    assert.equal(await restored.expireBatch(Date.now(), 1), 1)
    assert.equal(await restored.count('offers', {}), total - 1)
    await assertConsistent(restored)
    // Prove that the diagnostic detects a broken link on the disposable copy.
    await restored.pool.query(
      'UPDATE jdl.users SET "activeOrderId"=NULL WHERE _id=(SELECT _id FROM jdl.offers LIMIT 1)',
    )
    assert.equal((await restored.pool.query(diagnostic)).rows[0].missing_passenger, 1)
    console.log(
      'PASS pg_dump restore, permissions, reservations, audit history and writes in isolated database',
    )
  } finally {
    await restored.close()
  }
}

async function burst(db, staff, backup) {
  const total = 6000
  await db.pool.query(
    `WITH passengers AS (
    INSERT INTO jdl.users (_id,status,"createdAt","activeOrderId")
    SELECT 'burst'||i,'active',1,'burst'||i FROM generate_series(1,$1::int) i RETURNING _id
  ), bookings AS (
    INSERT INTO jdl.orders (_id,"passengerOpenid",status,pickup,"pickupAddress","createdAt","expiresAt")
    SELECT _id,_id,'pending',point(129,42),'fixture',1,2 FROM passengers RETURNING _id
  ) INSERT INTO jdl.offers SELECT _id,'fixture',1,2 FROM bookings`,
    [total],
  )
  if (backup) await backup(total)
  const lock = await db.pool.connect()
  const start = Date.now()
  try {
    await lock.query('BEGIN')
    await lock.query("SELECT _id FROM jdl.orders WHERE _id='burst1' FOR UPDATE")
    const results = await Promise.all([sweep(db), sweep(db)])
    assert.equal(results[0].checked + results[1].checked, total - 1)
    assert.equal(await db.count('offers', {}), 1)
    assert.equal((await db.read('users', 'burst1')).activeOrderId, 'burst1')
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
  }
  assert.equal((await sweep(db)).checked, 1)
  assert.equal(await db.count('orders', { status: 'pending' }), 0)
  assert.equal(await db.count('offers', {}), 0)
  assert.equal(
    (await db.pool.query('SELECT count(*)::int AS n FROM jdl.users WHERE "activeOrderId" IS NOT NULL'))
      .rows[0].n,
    0,
  )
  console.log(
    'PASS concurrent expiry of',
    total,
    'calls with locked reservation recovery in',
    Date.now() - start,
    'ms',
  )
  await assertConsistent(db)
  assert.equal((await staff.dailyCalls(Date.now() - 600000, Date.now())).waiting, 0)
}
async function inspect(db, url, folder) {
  if (ci) assert.equal(new URL(ci).pathname, '/jdl_ci')
  await db.pool.query(fs.readFileSync('backend/database/001_postgresql.sql', 'utf8'))
  if (ci) await db.pool.query(fs.readFileSync('backend/database/002_postgis.sql', 'utf8'))
  console.log(
    'PASS schema on PostgreSQL',
    (await db.pool.query('SHOW server_version')).rows[0].server_version,
  )
  Object.assign(process.env, {
    APP_ENV: 'dev',
    TERMS_VERSION: 't1',
    SMS_CODE_SECRET: randomBytes(32).toString('hex'),
    ADMIN_TOKEN_SECRET: randomBytes(32).toString('hex'),
    ACCEPT_TEMPLATE_ID: '',
    SMS_DAILY_LIMIT: '100',
  })
  await db.set('admins', 'staff', {
    username: 'ops',
    passwordHash: await bcrypt.hash('local', 4),
    canResolveOrders: true,
  })
  const clients = []
  async function service(role) {
    const uri = new URL(url)
    uri.username = role
    uri.password = randomBytes(32).toString('hex')
    await db.pool.query('CREATE ROLE ' + role + " LOGIN PASSWORD '" + uri.password + "'")
    const client = connect(uri.href, !!ci)
    clients.push(client)
    return client
  }
  try {
    const orders = await service('jdl_orders'),
      staff = await service('jdl_admin'),
      relay = await service('jdl_live')
    await db.pool.query(fs.readFileSync('backend/database/003_permissions.sql', 'utf8'))
    await db.pool.query(fs.readFileSync('backend/database/004_pickup_events.sql', 'utf8'))
    await db.pool.query(fs.readFileSync('backend/database/005_sms_limits.sql', 'utf8'))
    await assert.rejects(staff.read('smsBudget', 'x'), { code: '42501' })
    await assert.rejects(relay.read('users', 'x'), { code: '42501' })
    await assert.rejects(orders.read('admins', 'staff'), { code: '42501' })
    await assert.rejects(staff.read('smsCodes', 'x'), { code: '42501' })
    await assert.rejects(staff.set('users', 'x', { status: 'active', createdAt: 1 }), { code: '42501' })
    // 006 and every later migration, in order.
    for (const file of fs.readdirSync('backend/database').sort())
      if (/^\d{3}_/.test(file) && file >= '006')
        await db.pool.query(fs.readFileSync('backend/database/' + file, 'utf8'))
    await db.update('admins', 'staff', { staffRole: 'owner' })
    const viewer = { username: 'readonly', passwordHash: await bcrypt.hash('readonly-test', 4) }
    await db.set('admins', 'viewer', viewer)
    const auth =
      'Bearer ' +
      (
        await handleAdmin(staff, '', {
          action: 'login',
          username: viewer.username,
          password: 'readonly-test',
        })
      ).token
    await assert.rejects(handleAdmin(staff, auth, { action: 'orders' }), { status: 403 })
    await assert.rejects(handleAdmin(staff, auth, { action: 'saveSettings' }), { status: 403 })
    await db.update('admins', 'viewer', { staffRole: 'support' })
    await handleAdmin(staff, auth, { action: 'orders' })
    await assert.rejects(handleAdmin(staff, auth, { action: 'exportOrders' }), { status: 403 })
    console.log('PASS read and write permissions rechecked after live role change')
    console.log('PASS independent service logins and restricted grants')
    const held = await Promise.all(Array.from({ length: 4 }, () => orders.pool.connect()))
    const waiting = Array.from({ length: 64 }, () => orders.read('settings', 'default'))
    try {
      await assert.rejects(orders.read('settings', 'default'), { code: 'POOL_BUSY' })
      await assert.rejects(
        orders.runTransaction(async () => {}),
        { code: 'POOL_BUSY' },
      )
    } finally {
      held.forEach((client) => client.release())
      await Promise.all(waiting)
    }
    assert.equal(orders.pool.waitingCount, 0)
    console.log('PASS bounded pool rejects excess work and drains queued reads')
    await workflows(orders, staff, relay)
    await burst(orders, staff, folder ? (total) => restoreDrill(db, url, folder, total) : null)
  } finally {
    await Promise.all(clients.map((client) => client.close()))
  }
}
async function workflows(db, staff, relay) {
  const auth =
    'Bearer ' + (await handleAdmin(staff, '', { action: 'login', username: 'ops', password: 'local' })).token
  const admin = (action, fields = {}) => handleAdmin(staff, auth, { action, ...fields })
  const sms = {}
  const call = (user, action, fields = {}) =>
    route(db, user, { action, agreed: true, termsVersion: 't1', ...fields }, {}, async (p, c) => {
      sms[p] = c
    })
  const cache = ci
    ? require('../backend/realtime/node_modules/redis').createClient({ url: 'redis://127.0.0.1:6379' })
    : { isReady: true, ping: async () => 'PONG', set: async () => true }
  if (ci) await cache.connect()
  const secret = randomBytes(32).toString('hex')
  const live = await start(relay, cache, secret)
  try {
    live.server.listen(0, '127.0.0.1')
    await once(live.server, 'listening')
    const health = async () =>
      (await fetch('http://127.0.0.1:' + live.server.address().port + '/health')).status
    assert.equal(await health(), 200)
    if (!ci) {
      cache.isReady = false
      assert.equal(await health(), 503)
      cache.isReady = true
    }
    const open = async (key) => {
      const socket = new WebSocket('ws://127.0.0.1:' + live.server.address().port + '/live', {
        headers: { Authorization: 'Bearer ' + key },
      })
      await once(socket, 'open')
      return socket
    }
    const defaults = await admin('settings')
    assert.equal(defaults.serviceCity, '')
    await assert.rejects(admin('saveSettings', { data: defaults }), { safe: true })
    await admin('saveSettings', {
      data: { serviceCity: '测试', announcement: '', radiusMeters: 2500, orderTimeoutSeconds: 300 },
    })
    const pickup = { latitude: 42.9, longitude: 129.5, name: '广场' }
    for (let i = 0; i < 4; i++) {
      const user = 'u' + i,
        phone = '1390000000' + i
      await call(user, 'sendCode', { phone })
      await call(user, 'bindPhone', { phone, code: sms[phone] })
      assert.equal((await call(user, 'login')).verified, true)
      if (i < 2) continue
      await call(user, 'apply', { name: '测试司机', plate: '吉H1234' + i, model: '捷达', ...papers })
      const id = (await db.read('users', user)).applicationId
      await admin('reviewDriver', { id, approve: true })
      await call(user, 'duty', { online: true, location: pickup })
      await call(user, 'report', { location: pickup })
    }
    const roster = (await admin('drivers')).items
    assert.equal(roster.length, 2)
    assert.ok(roster.every((row) => Number.isSafeInteger(row.createdAt) && !('boundOpenid' in row)))
    assert.ok(roster.every((d) => d.phone.includes('****')))
    const driverId = (await db.read('users', 'u2')).driverId
    await assert.rejects(admin('driverStatus', { enabled: false, id: driverId }), { safe: true })
    await admin('driverStatus', { enabled: false, id: driverId, reason: '测试停用' })
    assert.equal((await db.read('drivers', driverId)).reason, '测试停用')
    assert.equal(await db.read('driverPresence', driverId), null)
    await assert.rejects(call('u2', 'duty', { online: true, location: pickup }))
    await admin('driverStatus', { enabled: true, id: driverId })
    await call('u2', 'duty', { online: true, location: pickup })
    console.log('PASS phone masking, suspension reason, removal from dispatch and reactivation')
    assert.equal((await call('u0', 'availability', { location: pickup })).available, 2)
    assert.equal((await call('u0', 'availability', { location: { ...pickup, latitude: 43 } })).available, 0)
    for (const metres of [2499, 2500, 2501]) {
      const location = { ...pickup, latitude: pickup.latitude + ((metres / 6371000) * 180) / Math.PI }
      assert.equal((await call('u0', 'availability', { location })).available, metres <= 2500 ? 2 : 0)
    }
    await assert.rejects(
      admin('saveDriver', {
        id: driverId,
        data: { name: '测试司机', plate: '吉H·12343', vehicleModel: '捷达' },
      }),
      { code: '23505' },
    )
    assert.equal((await db.read('drivers', driverId)).plate, '吉H12342')
    const book = { requestId: 'booking-001', pickup }
    // Hold a real row lock across the deadline. A read should see the committed
    // snapshot, while acceptance must wait and recheck the new deadline.
    const delayed = await call('u1', 'create', { ...book, requestId: 'lock-wait' })
    const locker = await db.pool.connect()
    let grab,
      committed = false
    try {
      await locker.query('BEGIN')
      await locker.query('UPDATE jdl.orders SET "expiresAt"=$2 WHERE _id=$1', [delayed.id, Date.now() + 500])
      const snapshot = await call('u1', 'get', { id: delayed.id })
      assert.equal(snapshot.status, 'pending')
      grab = call('u2', 'accept', { id: delayed.id, location: pickup })
      await new Promise((resolve) => setTimeout(resolve, 650))
      await locker.query('COMMIT')
      committed = true
    } finally {
      if (!committed) await locker.query('ROLLBACK')
      locker.release()
    }
    assert.equal((await grab).status, 'expired')
    assert.equal((await db.read('users', 'u1')).activeOrderId, '')
    assert.equal(await db.read('offers', delayed.id), null)
    console.log('PASS nonblocking order snapshot and expiry during row lock contention')
    process.env.DRIVER_TEMPLATE_ID = 'driver-test'
    process.env.DRIVER_TEMPLATE_FIELD = 'thing1'
    const deliveries = []
    const wechat = { openapi: { subscribeMessage: { send: async (message) => deliveries.push(message) } } }
    const secondId = (await db.read('users', 'u3')).driverId
    await call('u2', 'driverAlert')
    await call('u3', 'driverAlert')
    await db.update('driverPresence', secondId, { lastSeenAt: Date.now() - 61000 })
    const submit = () => route(db, 'u0', { action: 'create', ...book }, wechat)
    const [first, replay] = await Promise.all([submit(), submit()])
    assert.deepEqual(
      deliveries.map((m) => m.touser),
      ['u2'],
    )
    assert.equal((await db.read('driverPresence', driverId)).alertUntil, undefined)
    assert.ok((await db.read('driverPresence', secondId)).alertUntil)
    delete process.env.DRIVER_TEMPLATE_ID
    delete process.env.DRIVER_TEMPLATE_FIELD
    await call('u3', 'report', { location: pickup })
    console.log('PASS normalized plate uniqueness and single WeChat alert only for fresh presence')
    assert.equal(first.id, replay.id)
    const { id } = first
    const bounds = { west: 129, east: 130, north: 43, south: 42 }
    assert.equal((await admin('dispatch', { bounds })).points.length, 3)
    assert.equal((await call('u2', 'nearby', { location: pickup }))[0].id, id)
    for (const metres of [2499, 2500, 2501]) {
      const location = { ...pickup, latitude: pickup.latitude + ((metres / 6371000) * 180) / Math.PI }
      await call('u2', 'duty', { online: true, location })
      assert.equal((await call('u2', 'nearby', { location })).length, metres <= 2500 ? 1 : 0)
    }
    await call('u2', 'duty', { online: true, location: pickup })
    console.log('PASS 2499, 2500, 2501 metres in both search directions')
    const waiting = await staff.dailyCalls(Date.now() - 600000, Date.now())
    assert.equal(waiting.waiting, 1)
    assert.equal(waiting.oldest, first.createdAt)
    const pending = await call('u0', 'get', { id })
    const key = ticket({ action: 'get' }, pending, secret)
    const passenger = await open(key)
    if (ci) await assert.rejects(open(key), /401/)
    const update = once(passenger, 'message', { signal: AbortSignal.timeout(8000) })
    const race = await Promise.allSettled(
      ['u2', 'u3'].map((user) => call(user, 'accept', { id, location: pickup })),
    )
    assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal(race.find((x) => x.status === 'rejected').reason.code, 'ORDER_TAKEN')
    assert.equal(String((await update)[0]), 'change')
    console.log('PASS committed PostgreSQL notification through authenticated WebSocket')
    const winner = race[0].status === 'fulfilled' ? 'u2' : 'u3'
    assert.equal((await call('u0', 'get', { id })).driver.location.latitude, pickup.latitude)
    await assertConsistent(db)
    const driver = await open(ticket({ action: 'get' }, await call(winner, 'get', { id }), secret))
    for (const action of ['arrive', 'complete']) {
      const signals = [passenger, driver].map((ws) =>
        once(ws, 'message', { signal: AbortSignal.timeout(8000) }),
      )
      await call(winner, action, { id })
      for (const [message] of await Promise.all(signals)) assert.equal(String(message), 'change')
    }
    console.log('PASS arrival and boarding reach both pickup participants')
    assert.equal((await call('u0', 'history')).length, 1)
    assert.equal((await admin('orderDetail', { id })).passengerPhone, '139****0000')
    const summary = await admin('dashboard')
    assert.equal(summary.completed, 1)
    assert.equal(summary.waiting, 0)
    assert.equal(summary.overdue, 0)
    assert.equal(summary.expiryBacklog, 0)
    assert.equal(summary.delayed, 0)
    assert.ok(summary.online >= summary.available)
    assert.equal(summary.acceptanceRate, 50)
    assert.equal((await admin('exportOrders')).items.length, 2)
    const next = await call('u0', 'create', { ...book, requestId: 'booking-002' })
    await call(winner, 'accept', { id: next.id, location: pickup })
    await db.update('orders', next.id, { acceptedAt: Date.now() - 31 * 60000 })
    assert.equal(
      (
        await admin('orders', {
          filter: { status: 'overdue' },
          before: { createdAt: Date.now() + 1000, id: 'z' },
        })
      ).items.length,
      1,
    )
    const assigned = await open(ticket({ action: 'get' }, await call(winner, 'get', { id: next.id }), secret))
    const cancelled = once(assigned, 'message', { signal: AbortSignal.timeout(8000) })
    await admin('resolvePickup', { id: next.id, expectedStatus: 'accepted', reason: '双方确认' })
    assert.equal(String((await cancelled)[0]), 'change')
    const last = await call('u1', 'create', book)
    await db.update('orders', last.id, { expiresAt: Date.now() - 10 })
    assert.equal((await call('u1', 'get', { id: last.id })).status, 'expired')
    const unattended = await call('u1', 'create', { ...book, requestId: 'unattended' })
    await db.update('orders', unattended.id, { expiresAt: Date.now() - 10 })
    await sweep(db)
    assert.equal((await db.read('orders', unattended.id)).status, 'expired')
    assert.equal((await db.read('orders', last.id)).status, 'expired')
    await call('u1', 'feedback', { content: 'test' })
    await db.pool.query(`INSERT INTO jdl.feedback (_id,openid,content,"createdAt")
      SELECT 'batch'||i,'u1','kept',i FROM generate_series(1,41) i`)
    await db.set('feedback', 'other', { openid: 'u0', content: 'other', createdAt: 1 })
    await db.anonymize('feedback', ['other'], 'u1')
    assert.equal((await db.read('feedback', 'other')).openid, 'u0')
    await call('u1', 'deleteAccount')
    assert.equal(await db.count('feedback', { openid: '', content: 'kept' }), 41)
    assert.equal((await db.read('orders', last.id)).passengerPhone, '')
    assert.equal(await db.read('users', 'u1'), null)
    // Exercise concurrent writes through the production handler and a bounded pool.
    const users = Array.from({ length: 32 }, (_, i) => 'load' + i)
    await db.pool.query(`INSERT INTO jdl.users (_id,status,phone,"createdAt","acceptedAt","termsVersion")
      SELECT 'load'||i,'active','138000000'||lpad(i::text,2,'0'),1,1,'t1' FROM generate_series(0,31) i`)
    const calls = await Promise.all(users.map((user) => call(user, 'create', book)))
    assert.equal(new Set(calls.map((x) => x.id)).size, users.length)
    await call(winner, 'report', { location: pickup })
    const grabs = await Promise.allSettled(
      calls.map(({ id }) => call(winner, 'accept', { id, location: pickup })),
    )
    assert.equal(grabs.filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal(await db.count('orders', { status: 'accepted' }), 1)
    assert.equal(await db.count('offers', {}), users.length - 1)
    await Promise.all(calls.map(({ id }, i) => call(users[i], 'cancel', { id })))
    assert.equal(await db.count('offers', {}), 0)
    assert.equal((await db.read('drivers', (await db.read('users', winner)).driverId)).activeOrderId, '')
    console.log('PASS 32 concurrent bookings, one driver, no stranded reservations after cancellations')
    await call(winner, 'duty', { online: false })
    await call(winner, 'deleteAccount')
    assert.equal(await db.read('users', winner), null)
    for (const uid of ['u0', winner === 'u2' ? 'u3' : 'u2']) {
      const user = await db.read('users', uid)
      if (user.driverId) await call(uid, 'duty', { online: false })
      await db.update('users', uid, { status: 'blocked' })
      await call(uid, 'deleteAccount')
      assert.equal((await db.read('users', uid)).status, 'blocked')
    }
    const budget = (await db.find('smsBudget', {}))[0]
    process.env.SMS_DAILY_LIMIT = String(budget.count + 1)
    const texts = await Promise.allSettled(
      ['13500000001', '13500000002'].map((phone, i) => call('budget' + i, 'sendCode', { phone })),
    )
    assert.equal(texts.filter((t) => t.status === 'fulfilled').length, 1)
    assert.equal(texts.find((t) => t.status === 'rejected').reason.code, 'RATE_LIMITED')
    const uid = 'budget' + texts.findIndex((t) => t.status === 'fulfilled')
    await db.update('smsCodes', uid, { expiresAt: 1 })
    await sweep(db)
    const code = await db.read('smsCodes', uid)
    assert.equal(code.hash, undefined)
    assert.equal(code.phone, undefined)
    assert.equal(code.count, 1)
    console.log('PASS simultaneous requests for last SMS slot and expired code cleanup')
    console.log(
      'PASS SMS, approval, geospatial lookup, simultaneous bookings, competing drivers, pickup, export, recovery, expiry, deletion',
    )
  } finally {
    live.close()
    if (ci) cache.destroy()
  }
}
async function main() {
  if (ci) {
    const db = connect(ci, true)
    try {
      await inspect(db, ci)
    } finally {
      await db.close()
    }
    return
  }
  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  const folder = fs.mkdtempSync(path.resolve('.test-build/pg-test-'))
  const data = path.join(folder, 'cluster'),
    password = randomBytes(32).toString('hex'),
    pw = path.join(folder, 'pw')
  fs.writeFileSync(pw, password + '\n', { mode: 0o600 })
  let started = false,
    db
  try {
    run('initdb', [
      '-D',
      data,
      '--auth=scram-sha-256',
      '--no-sync', // Disposable cluster only.
      '--no-locale',
      '-E',
      'UTF8',
      '-U',
      'fixture',
      '--pwfile=' + pw,
    ])
    fs.unlinkSync(pw)
    run('pg_ctl', [
      '-D',
      data,
      '-l',
      path.join(folder, 'server.log'),
      '-o',
      '-p ' + port + ' -h 127.0.0.1',
      '-W',
      'start',
    ])
    started = true
    const url = 'postgresql://fixture:' + password + '@127.0.0.1:' + port + '/postgres'
    db = connect(url, false)
    for (let i = 0; i < 240; i++) {
      try {
        await db.pool.query('select 1')
        break
      } catch (e) {
        if (i === 239) throw e
        await new Promise((r) => setTimeout(r, 250))
      }
    }
    await inspect(db, url, folder)
  } finally {
    if (db) await db.close()
    if (started || fs.existsSync(path.join(data, 'postmaster.pid')))
      run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
    if (
      !fs.existsSync(path.join(data, 'postmaster.pid')) &&
      path.dirname(folder) === path.resolve('.test-build') &&
      path.basename(folder).startsWith('pg-test-')
    )
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
