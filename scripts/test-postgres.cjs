// Creates its own loopback-only cluster. Never connects to the configured application database.
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { createServer } = require('node:net')
const { connect } = require('../backend/cloudfunctions/orders/shared/postgres/index.cjs')
const { route, sweep, businessError } = require('../backend/cloudfunctions/orders')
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
const { ticket } = require('../backend/cloudfunctions/orders/core/realtime')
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
    // Exercise the actual schema-only worker with deletion requests outside the archive.
    const job = async (kind, file = null, expected = 'done', reason = /Pending restorations/) => {
      const id = await restored.insert('maintenanceJobs', {
        kind,
        file,
        createdAt: Date.now(),
        status: 'requested',
        adminId: 'staff-after-snapshot',
      })
      await assert.rejects(
        restored.insert('maintenanceJobs', { kind, createdAt: Date.now(), status: 'requested' }),
        { code: '23505' },
      )
      const worker = spawnSync(process.execPath, ['scripts/maintenance-worker.cjs', '--once'], {
        env: { ...env, MAINTENANCE_DATABASE_URL: target.href, BACKUP_DIR: folder, PG_BIN: bin },
        windowsHide: true,
        encoding: 'utf8',
        timeout: 90000,
      })
      assert.equal(worker.status, 0, worker.stderr)
      const done = await restored.read('maintenanceJobs', id)
      assert.equal(done.status, expected, worker.stderr)
      if (expected === 'failed') assert.match(done.note, reason)
      return done.file
    }
    await restored.recordDeletion('repeat-user', 100)
    await restored.add('users', 'repeat-user', { createdAt: 200, status: 'active' })
    await restored.add('users', 'restore-driver', { createdAt: 150, status: 'active', role: 'driver' })
    await restored.add('drivers', 'restore-d', {
      boundOpenid: 'restore-driver',
      phone: '13911111111',
      plate: 'RESTORE',
      name: 'test',
      vehicleModel: 'test',
      status: 'active',
      createdAt: 150,
    })
    await restored.update('users', 'restore-driver', { driverId: 'restore-d' })
    await restored.add('users', 'restore-passenger', { createdAt: 150, status: 'active' })
    await restored.add('orders', 'hold', {
      status: 'accepted',
      driverId: 'restore-d',
      passengerOpenid: 'restore-passenger',
      pickup: { latitude: 42, longitude: 129 },
      pickupAddress: 'test',
      acceptedAt: 200,
      createdAt: 190,
      expiresAt: 500,
    })
    await restored.update('users', 'restore-passenger', { activeOrderId: 'hold' })
    await restored.update('drivers', 'restore-d', { activeOrderId: 'hold' })
    const backup = await job('backup')
    await restored.recordDeletion('repeat-user', 300)
    await restored.recordDeletion('repeat-user', 110)
    await job('restore', backup)
    assert.equal(await restored.read('users', 'repeat-user'), null)
    assert.equal((await restored.read('deletionLog', 'repeat-user')).requestedAt, 300)
    assert.equal(await restored.expireBatch(Date.now(), 1), 1)
    assert.equal(await restored.count('offers', {}), total - 1)
    await assertConsistent(restored)
    // Prove that the diagnostic detects a broken link on the disposable copy.
    await restored.pool.query(
      'UPDATE jdl.users SET "activeOrderId"=NULL WHERE _id=(SELECT _id FROM jdl.offers LIMIT 1)',
    )
    assert.equal((await restored.pool.query(diagnostic)).rows[0].missing_passenger, 1)
    // A table added after the backup was taken: refused by name, before pg_restore touches anything.
    await restored.pool.query('CREATE TABLE jdl.newer (_id text PRIMARY KEY)')
    await job('restore', backup, 'failed', /no newer/)
    await restored.pool.query('DROP TABLE jdl.newer')
    await restored.recordDeletion('restore-driver', 300)
    await job('restore', backup, 'failed')
    assert.equal((await restored.read('users', 'restore-driver')).status, 'erase_pending')
    await assert.rejects(route(restored, 'restore-driver', { action: 'login' }), { code: 'UNAUTHENTICATED' })
    await restored.update('orders', 'hold', { status: 'cancelled' })
    await restored.update('users', 'restore-passenger', { activeOrderId: '' })
    await restored.update('drivers', 'restore-d', { activeOrderId: '' })
    await sweep(restored)
    assert.equal(await restored.read('users', 'restore-driver'), null)
    assert.equal((await restored.read('drivers', 'restore-d')).status, 'deleted')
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
// Roll back the entire high-density fixture before running the normal trip workflows.
async function denseArea(db) {
  const { repository } = require('../backend/cloudfunctions/orders/shared/postgres/index.cjs')
  const { dashboard } = require('../backend/cloudfunctions/admin/trips/dashboard')
  const client = await db.pool.connect()
  const repo = repository(client, false, !!ci)
  const q = (sql, args) => client.query(sql, args)
  const now = Date.parse('2026-02-01T12:00:00+08:00')
  const point = { longitude: 100.5, latitude: 30 }
  try {
    await q('BEGIN')
    await q(`INSERT INTO jdl.areas (_id,name,kind,polygon,dispatch,"createdAt")
      VALUES ('B','B','city','[]','{"mode":"assign"}',1),('A','A','city','[]','{"mode":"grab"}',1)`)
    await q(
      `INSERT INTO jdl.users (_id,status,"createdAt") SELECT 'p'||i,'active',1 FROM generate_series(0,51) i`,
    )
    await q(`INSERT INTO jdl.drivers (_id,"boundOpenid",phone,name,plate,"vehicleModel",status,online,"createdAt","areaId")
      SELECT 'd'||i,CASE WHEN i<=51 THEN 'p'||i END,'139'||lpad(i::text,8,'0'),'name','TEST'||i,'car','active',true,1,CASE WHEN i<=50 THEN 'B' ELSE 'A' END FROM generate_series(1,2051) i`)
    await q(
      `INSERT INTO jdl."driverPresence" (_id,status,online,plate,location,"lastSeenAt","locationUpdatedAt")
      SELECT 'd'||i,'active',true,'TEST'||i,point(100.5+i*0.0001,30),$1,$1 FROM generate_series(1,2051) i`,
      [now],
    )
    await q(
      `INSERT INTO jdl.orders (_id,"passengerOpenid",status,pickup,"pickupAddress","createdAt","expiresAt","areaId")
      SELECT 'o'||i,'p'||i,'pending',point(100.5+i*0.0001,30),'x',$1,$2,CASE WHEN i<=50 THEN 'B' ELSE 'A' END FROM generate_series(1,51) i`,
      [now, now + 300000],
    )
    const candidates = async (area) =>
      (await repo.candidates(point, 2500, now - 60000, [], 'p0', now, area)).map((r) => r._id)
    const offers = async (area, mode) =>
      (await repo.nearby(false, point, 2500, now, 'p0', 'd51', false, area, mode)).map((r) => r._id)
    const results = {
      assigned: await candidates('A'),
      open: await offers('A', 'grab'),
      mixed: await offers('', 'grab'),
    }
    assert.deepEqual(results, { assigned: ['d51'], open: ['o51'], mixed: ['o51'] })
    assert.equal((await candidates('')).length, 50)
    const scoped = await repo.find(
      'driverPresence',
      repo.command.and([
        repo.scopedPresence(['A']),
        { location: repo.command.within({ west: 100.70505, east: 100.70515, south: 29.99, north: 30.01 }) },
      ]),
    )
    assert.deepEqual(
      scoped.map((r) => r._id),
      ['d2051'],
    )
    await q(`UPDATE jdl.drivers SET expiry='{"license":"2025-12-31"}' WHERE _id='d51'`)
    assert.deepEqual(await candidates('A'), [])
    await q(`UPDATE jdl.drivers SET expiry=NULL WHERE _id='d51'`)
    await q(`UPDATE jdl."driverPresence" SET "alertUntil"=$1`, [now + 60000])
    assert.deepEqual(await repo.claimAlerts('o2', now), [])
    const offer = { driverId: 'd6', assignedUntil: now + 30000 }
    await q(
      `UPDATE jdl.orders SET "assignedTo"='d6',"assignedUntil"=$1,"alertsChecked"=false WHERE _id='o2'`,
      [offer.assignedUntil],
    )
    assert.deepEqual(await repo.claimAlerts('o2', now, { ...offer, driverId: 'd5' }), [])
    assert.deepEqual(await repo.claimAlerts('o2', now, { ...offer, assignedUntil: now + 1000 }), [])
    assert.deepEqual(await repo.claimAlerts('o2', now, offer), [{ recipient: 'p6' }])
    assert.deepEqual(await repo.claimAlerts('o2', now, offer), [])
    await q(`UPDATE jdl.orders SET "assignedTo"=NULL,"assignedUntil"=NULL WHERE _id='o2'`)
    await q(`UPDATE jdl.orders SET "assignedTo"='d3',"assignedUntil"=$1 WHERE _id='o3'`, [now + 60000])
    assert.deepEqual(await repo.claimAlerts('o3', now), []) // self
    await q(`UPDATE jdl.orders SET "assignedTo"='d3',"assignedUntil"=$1 WHERE _id='o4'`, [now + 60000])
    assert.deepEqual(await repo.claimAlerts('o4', now), [{ recipient: 'p3' }])
    assert.equal((await repo.read('driverPresence', 'd4')).alertUntil, now + 60000)
    await q(`UPDATE jdl.orders SET "assignedTo"=NULL,"assignedUntil"=NULL WHERE _id IN ('o3','o4')`)
    await q("UPDATE jdl.drivers SET online=false WHERE _id='d1'")
    assert.deepEqual(await candidates('A'), ['d51'])
    await q(`UPDATE jdl.areas SET enabled=false WHERE _id='A'`)
    const { offerRules } = require('../backend/cloudfunctions/orders/core/config')
    const rulesOf = await offerRules(repo, {}, [{ areaId: 'A' }, { areaId: 'B' }, { areaId: 'missing' }])
    assert.equal(rulesOf({ areaId: 'A' }).dispatch.mode, 'grab')
    assert.equal(rulesOf({ areaId: 'B' }).dispatch.mode, 'assign')
    assert.equal(rulesOf({ areaId: 'missing' }).dispatch.mode, 'grab')
    assert.deepEqual(await offers('', 'assign'), ['o51'])
    await q(`UPDATE jdl.areas SET dispatch='{"idle":1}' WHERE _id='B'`)
    assert.equal((await offers('', 'grab')).length, 50)
    assert.deepEqual(await offers('', 'assign'), ['o51'])
    await q(`UPDATE jdl.orders SET "assignedTo"='d51',"assignedUntil"=$1 WHERE _id='o1'`, [now + 5000])
    assert.deepEqual(await offers('', 'assign'), ['o1', 'o51'])
    await q(`UPDATE jdl.orders SET "assignedUntil"=$1 WHERE _id='o1'`, [now])
    assert.deepEqual(await offers('', 'assign'), ['o51'])
    await q(`UPDATE jdl.orders SET "areaId"=NULL WHERE _id='o1'`)
    assert.deepEqual(await offers('A', 'grab'), ['o1', 'o51'])
    await q(
      `INSERT INTO jdl.declines (_id,"orderId","driverId",reason,assigned,"createdAt") VALUES ('test','o1','d51','test',false,1)`,
    )
    assert.deepEqual(await offers('A', 'grab'), ['o51'])
    assert.deepEqual(await repo.candidates(point, 2500, now - 60000, [], 'p0', now, 'A', 'o1'), [])
    await q(`UPDATE jdl.orders SET "areaId"='B' WHERE _id='o1'`)
    // A call in key area K of city A: city drivers and K's own drivers may take it, and K's mode wins.
    await q('SAVEPOINT zone')
    await q(
      `INSERT INTO jdl.areas (_id,name,kind,polygon,dispatch,"createdAt") VALUES ('K','K','key','[]','{}',1)`,
    )
    await q(`UPDATE jdl.orders SET "zoneId"='K',"alertsChecked"=false WHERE _id='o51'`)
    await q(`UPDATE jdl.drivers SET "areaId"='K',online=true WHERE _id='d50'`)
    const zoned = (await repo.candidates(point, 2500, now - 60000, [], 'p0', now, 'A', '', 'K')).map(
      (r) => r._id,
    )
    assert.deepEqual(zoned, ['d50', 'd51'])
    assert.deepEqual(await offers('A', 'grab'), ['o51'])
    assert.deepEqual(await offers('K', 'grab'), ['o51'])
    await q(`UPDATE jdl.areas SET dispatch='{"mode":"assign"}' WHERE _id='K'`)
    assert.deepEqual(await offers('A', 'grab'), [])
    assert.deepEqual(await repo.claimAlerts('o51', now), [])
    await q(`UPDATE jdl.areas SET dispatch=NULL WHERE _id='K'`)
    await q(`UPDATE jdl.orders SET "alertsChecked"=false WHERE _id='o51'`)
    await q(`UPDATE jdl."driverPresence" SET "alertUntil"=$1 WHERE _id='d50'`, [now + 60000])
    assert.ok((await repo.claimAlerts('o51', now)).some((r) => r.recipient === 'p50'))
    assert.equal((await dashboard({ ...repo }, now, ['K'])).calls, 1)
    await q(
      `INSERT INTO jdl.alerts (_id,kind,"orderId",detail,"areaId","createdAt") VALUES ('za','sos','o51','x','A',1)`,
    )
    assert.equal((await repo.read('alerts', 'za')).zoneId, 'K')
    await q('ROLLBACK TO SAVEPOINT zone')
    await q(`UPDATE jdl."driverPresence" SET online=false WHERE _id='d2051'`)
    let count = 1
    for (const target of [5000, 5001, 5101]) {
      await q(
        `INSERT INTO jdl.orders (_id,"passengerOpenid",status,pickup,"pickupAddress","createdAt","expiresAt","areaId","cancelledAt")
        SELECT 'cancel'||i,'p0','cancelled',point(100.5,30),'x',$1,$2,'A',$1 FROM generate_series($3::int,$4::int) i`,
        [now, now + 300000, count, target - 1],
      )
      count = target
      if (target === 5001) await q(`UPDATE jdl."driverPresence" SET online=true WHERE _id='d2051'`)
      const summary = await dashboard({ ...repo }, now, ['A'])
      const expected = (
        await q(
          `SELECT count(*)::int AS calls,count(*) FILTER (WHERE status='cancelled')::int AS cancelled FROM jdl.orders WHERE "areaId"='A'`,
        )
      ).rows[0]
      assert.equal(summary.calls, expected.calls)
      assert.equal(summary.cancelled, expected.cancelled)
      assert.equal(summary.cancellationRate, 100)
      assert.equal(summary.online, target === 5000 ? 2000 : 2001)
      assert.equal(summary.available, summary.online)
    }
    assert.equal((await dashboard(repo, now, ['A', 'B'])).calls, 5151)
    assert.equal((await dashboard(repo, now)).calls, 5151)
    assert.equal((await dashboard(repo, now, ['empty'])).calls, 0)
    await q(
      `INSERT INTO jdl.orders (_id,"driverId",status,pickup,"pickupAddress","createdAt","expiresAt","areaId","boardedAt","completedAt")
       SELECT 'trip'||i,'d51','completed',point(100.5,30),'boarded',$1::bigint-100,$1,'A',$1,$1 FROM generate_series(1,5001)i`,
      [now],
    )
    const hot = await repo.hotSpots(now - 1000, ['A'], 0.005)
    assert.equal(hot.orders, 5001)
    assert.equal(hot.items[0].address, 'boarded')
    assert.equal((await repo.hotSpots(now - 1000, ['B'], 0.005)).orders, 0)
    console.log('PASS dense cross-area assignment, offer visibility and uncapped regional metrics')
  } finally {
    await q('ROLLBACK')
    client.release()
  }
}

async function recordingPrivacy(db, orders, staff) {
  const now = Date.now()
  const day = 86400000
  const media = 'https://example.test/audio'
  const trip = {
    passengerOpenid: 'call-passenger',
    status: 'cancelled',
    pickup: { longitude: 129, latitude: 42 },
    pickupAddress: 'test',
    createdAt: 1,
    expiresAt: 2,
  }
  await db.add('users', trip.passengerOpenid, { status: 'active', createdAt: 1 })
  await assert.rejects(orders.update('recordings', 'call:missing', { url: null }), { code: '42501' })
  await db.add('orders', 'retire-me', {
    ...trip,
    privacyBinding: 'retired-provider',
    privacyUntil: now + 3600000,
  })
  await staff.update('orders', 'retire-me', {
    privacyBinding: null,
    privacyUntil: null,
    privacyNumber: null,
  })
  assert.equal((await orders.read('retiredBindings', 'retired-provider')).expiresAt, now + 3600000)
  await orders.remove('retiredBindings', 'retired-provider')
  const history = await orders.read('recordingBindings', 'retired-provider')
  assert.equal(history.expiresAt, now + 3600000 + day)
  await orders.update('orders', 'retire-me', { privacyBinding: 'claim:pending' })
  await orders.clearRecordingBindings(now)
  assert.equal((await orders.read('orders', 'retire-me')).privacyBinding, 'claim:pending')
  await orders.update('orders', 'retire-me', { privacyBinding: 'replacement', privacyUntil: now + 7200000 })
  assert.equal(await orders.read('recordingBindings', 'claim:pending'), null)
  await staff.saveRecording('retired-provider', 'delayed', media, 2, now)
  await staff.saveRecording('replacement', 'live', null, 3, now)
  assert.equal((await staff.read('recordings', 'call:delayed')).orderId, 'retire-me')
  assert.equal((await staff.read('recordings', 'call:live')).orderId, 'retire-me')

  // Without a renewal the final binding still expires, even if the timer is late.
  const expired = now - 60000
  const cutoff = expired + day
  await db.add('orders', 'different-trip', {
    ...trip,
    privacyBinding: 'different-provider',
    privacyNumber: '17000000000',
    privacyUntil: expired,
  })
  const original = await staff.read('recordings', 'call:delayed')
  assert.equal(
    await staff.saveRecording('different-provider', 'delayed', 'https://example.test/other', 99, now + 1),
    false,
  )
  assert.deepEqual(await staff.read('recordings', 'call:delayed'), original)
  async function detached(id) {
    const row = await staff.read('recordings', 'call:' + id)
    assert.equal(row.orderId, '')
    assert.equal(row.url, undefined)
  }
  await staff.saveRecording('different-provider', 'boundary', media, 1, cutoff - 1)
  assert.equal((await staff.read('recordings', 'call:boundary')).url, media)
  await staff.saveRecording('different-provider', 'outside', media, 1, cutoff)
  await detached('outside')
  await orders.clearRecordingBindings(now)
  const cleared = await orders.read('orders', 'different-trip')
  for (const field of ['privacyBinding', 'privacyNumber', 'privacyUntil'])
    assert.equal(cleared[field], undefined)
  assert.equal(await orders.read('retiredBindings', 'different-provider'), null)
  assert.equal((await orders.read('recordingBindings', 'different-provider')).expiresAt, cutoff)
  await staff.saveRecording('different-provider', 'pending', null, 4, cutoff - 1)
  await staff.saveRecording('different-provider', 'pending', media, 5, cutoff)
  const pending = await staff.read('recordings', 'call:pending')
  assert.equal(pending.orderId, 'different-trip')
  assert.equal(pending.url, undefined)
  await orders.clearRecordingBindings(cutoff)
  assert.equal(await orders.read('recordingBindings', 'different-provider'), null)
  await orders.update('orders', 'different-trip', { privacyBinding: 'stale', privacyUntil: now - day - 1 })
  await orders.clearRecordingBindings(now)
  assert.equal(await orders.read('recordingBindings', 'stale'), null)
  assert.equal((await orders.read('orders', 'different-trip')).privacyBinding, undefined)
  await db.remove('orders', 'different-trip')

  await staff.saveRecording('retired-provider', 'too-late', media, 4, history.expiresAt)
  await detached('too-late')
  await orders.clearRecordingBindings(history.expiresAt)
  assert.equal(await orders.read('recordingBindings', 'retired-provider'), null)
  await staff.saveRecording('retired-provider', 'delayed', null, 5, history.expiresAt)
  const retried = await staff.read('recordings', 'call:delayed')
  assert.equal(retried.orderId, 'retire-me')
  assert.equal(retried.seconds, 5)
  assert.equal(retried.url, media)

  await orders.update('orders', 'retire-me', {
    privacyBinding: 'final',
    privacyUntil: history.expiresAt + day,
  })
  await staff.saveRecording('final', 'last', media, 3, history.expiresAt)
  assert.equal((await staff.read('recordings', 'call:last')).url, media)
  // Hold erasure open while a provider callback resolves the old historical mapping.
  let racing
  await orders.runTransaction(async (tx) => {
    await tx.anonymize('orders', ['retire-me'], trip.passengerOpenid)
    racing = staff.saveRecording('replacement', 'racing', media, 3, history.expiresAt)
    for (let i = 0; i < 100; i++) {
      const { rowCount } = await db.pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE usename='jdl_admin' AND wait_event_type='Lock'",
      )
      if (rowCount) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.fail('callback did not wait for passenger erasure')
  })
  await racing
  assert.equal(await orders.read('recordingBindings', 'final'), null)
  assert.equal(await orders.read('recordingBindings', 'replacement'), null)
  await detached('delayed')
  await detached('live')
  await staff.saveRecording('replacement', 'live', media, 5, history.expiresAt + 1)
  for (const id of ['outside', 'too-late', 'delayed', 'live', 'racing', 'last']) {
    await detached(id)
    await db.remove('recordings', 'call:' + id)
  }
  await db.remove('orders', 'retire-me')
  await orders.remove('retiredBindings', 'final')
  await db.remove('users', trip.passengerOpenid)
  console.log('PASS recording expiry, revocation, conflict, retries and concurrent passenger erasure')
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
      if (/^\d{3}_/.test(file) && file >= '006') {
        if (file.startsWith('015_')) {
          await db.set('alerts', 'legacy', {
            kind: 'sos',
            detail: '乘客发起紧急求助，位置 旧地址（129.12345,42.12345）',
            createdAt: 1,
            reporter: 'passenger',
          })
        }
        if (file.startsWith('019_')) {
          await db.pool
            .query(`INSERT INTO jdl.orders (_id,status,pickup,"pickupAddress","createdAt","expiresAt")
            VALUES ('erased','cancelled',point(129,42),'已注销',1,2);
            INSERT INTO jdl.recordings (_id,"orderId","callId",url,"createdAt")
            VALUES ('call:legacy','erased','legacy','https://example.test/legacy',1)`)
        }
        await db.pool.query(fs.readFileSync('backend/database/' + file, 'utf8'))
        if (file.startsWith('019_')) {
          const scrubbed = await staff.read('recordings', 'call:legacy')
          assert.equal(scrubbed.orderId, '')
          assert.equal(scrubbed.url, undefined)
          await db.remove('recordings', 'call:legacy')
          await db.remove('orders', 'erased')
        }
      }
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
    // Reference tables a role may only read must still be readable inside its transactions,
    // and staff must be able to blacklist without UPDATE on the blacklist.
    const owner =
      'Bearer ' +
      (await handleAdmin(staff, '', { action: 'login', username: 'ops', password: 'local' })).token
    const legacy = await handleAdmin(staff, owner, { action: 'sosContact', id: 'legacy' })
    assert.equal(legacy.point, '42.12345,129.12345')
    await db.remove('alerts', 'legacy')
    console.log('PASS existing 014 SOS stays readable after upgrade')
    await orders.runTransaction((tx) => tx.read('areas', 'missing'))
    await staff.runTransaction((tx) => tx.read('blacklist', 'missing'))
    await handleAdmin(staff, owner, {
      action: 'saveBlacklist',
      kind: 'plate',
      value: '吉H12345',
      reason: '测试',
    })
    await handleAdmin(staff, owner, {
      action: 'saveBlacklist',
      kind: 'plate',
      value: '吉H12345',
      reason: '测试',
    })
    assert.equal((await db.find('blacklist', {})).length, 1)
    await handleAdmin(staff, owner, { action: 'removeBlacklist', id: 'plate:吉H12345', confirmed: true })
    await handleAdmin(staff, owner, {
      action: 'saveBlacklist',
      kind: 'phone',
      value: '13812345678',
      reason: 'test',
    })
    await handleAdmin(staff, owner, { action: 'removeBlacklist', id: 'phone:13812345678', confirmed: true })
    assert.ok(
      !JSON.stringify(await db.find('adminLogs', { action: 'removeBlacklist' })).includes('13812345678'),
    )
    await recordingPrivacy(db, orders, staff)
    await db.add('areas', 'notice-zone', { name: 'area', kind: 'city', polygon: [], createdAt: 1 })
    await handleAdmin(staff, owner, {
      action: 'saveAnnouncement',
      title: 'area',
      content: 'local',
      audience: 'passenger',
      areaId: 'notice-zone',
    })
    const [notice] = await db.find('announcements', { areaId: 'notice-zone' })
    const removeZone = () =>
      handleAdmin(staff, owner, { action: 'removeArea', id: 'notice-zone', confirmed: true })
    await assert.rejects(removeZone(), /公告/)
    await handleAdmin(staff, owner, { action: 'saveAnnouncement', id: notice._id, active: false })
    await removeZone()
    assert.equal((await db.read('announcements', notice._id)).retired, true)
    await assert.rejects(
      handleAdmin(staff, owner, { action: 'saveAnnouncement', id: notice._id, active: true }),
      /已归档/,
    )
    assert.equal((await db.find('blacklist', {})).length, 0)
    console.log('PASS read-only reference tables and blacklist writes under service roles')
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
    await denseArea(db)
    await workflows(orders, staff, relay)
    await reviewFixes(orders, db)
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
  const uploaded = new Set()
  const storage = {
    async getTempFileURL({ fileList }) {
      return {
        fileList: fileList.map(({ fileID }) => ({
          fileID,
          status: 0,
          tempFileURL: 'https://storage.test/' + fileID,
        })),
      }
    },
  }
  const call = (user, action, fields = {}) =>
    route(db, user, { action, agreed: true, termsVersion: 't1', ...fields }, storage, async (p, c) => {
      sms[p] = c
    })
  const cache = ci
    ? require('../backend/realtime/node_modules/redis').createClient({ url: 'redis://127.0.0.1:6379' })
    : { isReady: true, ping: async () => 'PONG', set: async () => true }
  if (ci) await cache.connect()
  const secret = randomBytes(32).toString('hex')
  const live = await start(relay, cache, secret)
  let storageFetch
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
    storageFetch = require('node:test').mock.method(global, 'fetch', async (url) =>
      uploaded.has(url.slice('https://storage.test/'.length))
        ? new Response('x', { status: 206 })
        : new Response(null, { status: 404 }),
    )
    for (let i = 0; i < 4; i++) {
      const user = 'u' + i,
        phone = '1390000000' + i
      await call(user, 'sendCode', { phone })
      await call(user, 'bindPhone', { phone, code: sms[phone] })
      assert.equal((await call(user, 'login')).verified, true)
      if (i < 2) continue
      process.env.PAPER_STORAGE_ROOT = 'cloud://test.bucket'
      const photos = {}
      for (const kind of Object.keys(papers.photos))
        photos[kind] = (await call(user, 'reserveUpload', { kind })).fileID
      const apply = () =>
        call(user, 'apply', { name: '测试司机', plate: '吉H1234' + i, model: '捷达', ...papers, photos })
      for (const file of Object.values(photos)) if (file !== photos.face) uploaded.add(file)
      await assert.rejects(apply(), { code: 'INVALID' })
      assert.ok((await db.read('uploads', photos.face)).cleanupAt)
      assert.equal(await db.read('confirmedUploads', photos.idCard), null)
      uploaded.add(photos.face)
      await apply()
      assert.ok((await staff.read('confirmedUploads', photos.face)).confirmedAt)
      assert.equal((await db.read('uploads', photos.face)).cleanupAt, undefined)
      const id = (await db.read('users', user)).applicationId
      await admin('reviewDriver', {
        id,
        revision: (await db.read('drivers', id)).reviewRevision,
        approve: true,
      })
      if (i === 2) {
        const face = (await call(user, 'reserveUpload', { kind: 'face' })).fileID
        uploaded.add(face)
        await call(user, 'requestChange', { photos: { face } })
        assert.equal((await db.read('uploads', face)).cleanupAt, undefined)
        await admin('reviewChange', {
          id,
          revision: (await db.read('drivers', id)).reviewRevision,
          approve: false,
          reason: '模糊',
        })
        assert.deepEqual(await db.claimUploads(Date.now() + 1000), [face])
        await db.remove('uploads', face)
        assert.equal(await db.read('confirmedUploads', face), null)
        assert.equal((await db.read('uploads', photos.face)).cleanupAt, undefined)
        await assert.rejects(call(user, 'requestChange', { photos: { face } }), { code: 'INVALID' })
      }
      await call(user, 'duty', { online: true, location: pickup })
      await call(user, 'report', { location: pickup })
    }
    process.env.REALTIME_SECRET = secret
    storageFetch.mock.restore()
    const sosFeed = new WebSocket('ws://127.0.0.1:' + live.server.address().port + '/live', [
      'jdl-admin',
      (await admin('sosTicket')).ticket,
    ])
    await once(sosFeed, 'open')
    const signal = once(sosFeed, 'message', { signal: AbortSignal.timeout(5000) })
    const confirmation = { incidentId: 'same-incident', location: pickup }
    await Promise.all(Array.from({ length: 8 }, () => call('u0', 'sos', confirmation)))
    assert.equal(String((await signal)[0]), 'change')
    const queue = await admin('pendingCount', { includeIds: true })
    assert.equal(queue.unacknowledged.length, 1)
    const [incident] = (await admin('alerts', { filter: { kind: 'sos' } })).items
    assert.equal(incident.unassigned, true)
    assert.equal(incident.reporter, '乘客')
    assert.doesNotMatch(incident.detail, /129\.5|广场/)
    assert.deepEqual(await admin('sosContact', { id: incident._id }), {
      phone: '13900000000',
      point: '42.90000,129.50000',
    })
    const claimed = once(sosFeed, 'message', { signal: AbortSignal.timeout(5000) })
    await admin('handleAlert', { id: incident._id, stage: 'claimed' })
    await claimed
    const beforeFix = await db.read('alerts', incident._id)
    const gpsUpdate = once(sosFeed, 'message', { signal: AbortSignal.timeout(5000) })
    const fresh = { ...confirmation, freshFix: true, location: { ...pickup, latitude: 42.91 } }
    await Promise.all([call('u0', 'sos', fresh), call('u0', 'sos', confirmation)])
    assert.equal(String((await gpsUpdate)[0]), 'change')
    sosFeed.close()
    const afterFix = await db.read('alerts', incident._id)
    assert.equal(afterFix.locationVersion, 2)
    assert.equal(afterFix.responseState, 'claimed')
    assert.equal(afterFix.handledBy, beforeFix.handledBy)
    assert.equal(afterFix.respondedAt, beforeFix.respondedAt)
    assert.equal((await admin('sosContact', { id: incident._id })).point, '42.91000,129.50000')
    assert.deepEqual((await admin('pendingCount', { includeIds: true })).unacknowledged, [])
    await admin('handleAlert', { id: incident._id, stage: 'resolved', note: '测试已核实' })
    await call('u0', 'sos', confirmation)
    assert.equal((await admin('pendingCount')).sos, 0)
    await assert.rejects(admin('sosContact', { id: incident._id }), { safe: true })
    for (const stage of ['claimed', 'resolved']) {
      const incidentId = 'race-' + stage
      await call('u0', 'sos', { incidentId })
      const [openAlert] = await db.find('alerts', { kind: 'sos', handled: false })
      const act = (stage) => admin('handleAlert', { id: openAlert._id, stage, note: '测试已核实' })
      if (stage === 'resolved') await act('claimed')
      await Promise.all([act(stage), call('u0', 'sos', { incidentId, freshFix: true, location: pickup })])
      const result = await db.read('alerts', openAlert._id)
      assert.equal(result.responseState, stage)
      assert.ok(result.handledBy)
      if (stage === 'claimed') {
        assert.equal(result.locationVersion, 2)
        await act('resolved')
      }
      await call('u0', 'sos', { incidentId, freshFix: true, location: { ...pickup, latitude: 40 } })
      const closed = await db.read('alerts', openAlert._id)
      assert.equal(closed.handled, true)
      assert.deepEqual(closed.location, result.location)
    }
    assert.equal((await admin('pendingCount')).sos, 0)
    console.log('PASS concurrent SOS, late GPS wakeup, callback, claim and resolution')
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
        revision: (await db.read('drivers', driverId)).reviewRevision,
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
    for (const action of ['arrive', 'board', 'complete']) {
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
    const daily = (await call(winner, 'login')).driver
    assert.equal(daily.count, 1)
    const finalFare = (await db.read('orders', id)).fare
    assert.equal(daily.dailyFare, finalFare.total)
    assert.equal(daily.dailyMeters, finalFare.meters)
    assert.equal(summary.waiting, 0)
    assert.equal(summary.overdue, 0)
    assert.equal(summary.expiryBacklog, 0)
    assert.equal(summary.delayed, 0)
    assert.ok(summary.online >= summary.available)
    assert.equal(summary.acceptanceRate, 50)
    assert.equal((await admin('exportOrders')).items.length, 2)
    const next = await call('u0', 'create', { ...book, requestId: 'booking-002' })
    await call(winner, 'accept', { id: next.id, location: pickup })
    // Staff 改派 and 延长等待 run under the jdl_admin column grants.
    await admin('requeueOrder', {
      id: next.id,
      assignment: (await admin('orderDetail', { id: next.id })).assignment,
      reason: '司机联系不上',
      confirmed: true,
    })
    assert.equal((await db.read('orders', next.id)).status, 'pending')
    await admin('extendOrder', { id: next.id, minutes: 2 })
    await assert.rejects(call(winner, 'accept', { id: next.id, location: pickup }))
    const loser = winner === 'u2' ? 'u3' : 'u2'
    await call(loser, 'duty', { online: true, location: pickup })
    await admin('assignOrder', { id: next.id, driverId: (await db.read('users', loser)).driverId })
    await call(loser, 'accept', { id: next.id, location: pickup })
    assert.equal(await db.silentTrips(Date.now(), 10).then((ids) => ids.includes(next.id)), false)
    assert.ok(Array.isArray(await db.unassignedCalls(Date.now(), Date.now(), 10)))
    assert.equal(typeof (await db.queueClosedNotices(Date.now(), 3600000)), 'number')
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
    const assigned = await open(ticket({ action: 'get' }, await call(loser, 'get', { id: next.id }), secret))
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
    await db.update('orders', last.id, { note: '南门等', shareToken: 'share-secret' })
    const toErase = { incidentId: 'erase-passenger', location: pickup }
    await call('u1', 'sos', toErase)
    const [passengerAlert] = await db.find('alerts', { passengerOpenid: 'u1', kind: 'sos' })
    await Promise.all([
      call('u1', 'sos', { ...toErase, freshFix: true }).catch((error) =>
        assert.equal(error.code, 'UNAUTHENTICATED'),
      ),
      call('u1', 'deleteAccount'),
    ])
    const erased = await db.read('alerts', passengerAlert._id)
    assert.equal(erased.locationErased, true)
    assert.equal(erased.location, undefined)
    assert.doesNotMatch(erased.detail, /广场|129\.5/)
    // What the person wrote is erased with the account; the rows stay for staff history.
    assert.equal(await db.count('feedback', { openid: '', content: '已注销' }), 42)
    const scrubbed = await db.read('orders', last.id)
    assert.equal(scrubbed.passengerPhone, '')
    assert.ok(!scrubbed.note)
    assert.ok(!scrubbed.shareToken)
    assert.equal(scrubbed.pickupAddress, '已注销')
    assert.equal(scrubbed.pickup.latitude, Math.round(pickup.latitude * 100) / 100)
    assert.equal(await db.read('users', 'u1'), null)
    // The deletion is logged outside backups so a restore can erase the account again.
    assert.ok((await db.find('deletionLog', { _id: 'u1' }, { limit: 1 })).length)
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
    const heldIndex = grabs.findIndex((result) => result.status === 'fulfilled')
    const linked = { incidentId: 'driver-on-trip', id: calls[heldIndex].id, location: pickup }
    await call(winner, 'sos', linked)
    const [linkedAlert] = await db.find('alerts', { orderId: linked.id, kind: 'sos' })
    assert.equal(linkedAlert.passengerOpenid, users[heldIndex])
    await Promise.all(calls.map(({ id }, i) => call(users[i], 'cancel', { id })))
    await call(users[heldIndex], 'deleteAccount')
    const unlinked = await db.read('alerts', linkedAlert._id)
    assert.equal(unlinked.passengerOpenid, '')
    assert.equal(unlinked.locationErased, false)
    assert.equal(unlinked.locationVersion, 1)
    assert.deepEqual(unlinked.location, linkedAlert.location)
    await call(winner, 'sos', { ...linked, freshFix: true, location: { ...pickup, latitude: 42.92 } })
    assert.equal((await db.read('alerts', linkedAlert._id)).location.latitude, 42.92)
    assert.equal(await db.count('offers', {}), 0)
    assert.equal((await db.read('drivers', (await db.read('users', winner)).driverId)).activeOrderId, '')
    console.log('PASS 32 concurrent bookings, one driver, no stranded reservations after cancellations')
    await call(winner, 'duty', { online: false })
    const report = { incidentId: 'erase-driver', location: pickup }
    await call(winner, 'sos', report)
    const [driverAlert] = await db.find('alerts', {
      driverId: (await db.read('users', winner)).driverId,
      orderId: '',
      kind: 'sos',
      reporter: 'driver',
    })
    assert.ok(driverAlert.location)
    await call(winner, 'deleteAccount')
    const erasedDriver = await db.read('alerts', driverAlert._id)
    assert.equal((await db.read('alerts', linkedAlert._id)).locationErased, true)
    assert.equal(erasedDriver.locationErased, true)
    assert.equal(erasedDriver.location, undefined)
    assert.equal((await admin('sosContact', { id: driverAlert._id })).point, '')
    await assert.rejects(call(winner, 'sos', { ...report, freshFix: true }), { code: 'UNAUTHENTICATED' })
    console.log('PASS passenger and driver SOS location erasure')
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
    storageFetch?.mock.restore()
    live.close()
    if (ci) cache.destroy()
  }
}
// Dispatch, privacy and operations review fixes against the real schema and grants.
async function reviewFixes(db, owner) {
  const now = Date.now()
  const q = (sql, params) => owner.pool.query(sql, params)
  const here = { longitude: 100.5, latitude: 30 }
  await q(`INSERT INTO jdl.users (_id,status,role,phone,"createdAt") VALUES
    ('rf_p','active','passenger','13700000001',1),('rf_p2','active','passenger','13700000002',1),
    ('rf_d1','active','driver','13700000011',1),('rf_d2','active','driver','13700000012',1)`)
  await q(`INSERT INTO jdl.drivers (_id,"boundOpenid",phone,name,plate,"vehicleModel",status,online,"createdAt",
      photos,changes,"faceCheck",expiry,seats,avatar,tags,stats,"areaId") VALUES
    ('rf1','rf_d1','13700000011','甲','吉RF0001','捷达','active',true,1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
    ('rf2','rf_d2','13700000012','乙','吉RF0002','捷达','active',true,1,
      '{"idCard":"cloud://env/p/id.jpg"}','{"photos":{"face":"cloud://env/p/face.jpg"}}','{"passed":true}',
      '{"license":"2099-01-01"}',5,'cloud://env/a.jpg','["x"]','{"completed":2}','rf_area')`)
  await q("UPDATE jdl.users SET \"driverId\"='rf1' WHERE _id='rf_d1'")
  await q("UPDATE jdl.users SET \"driverId\"='rf2' WHERE _id='rf_d2'")
  await q(
    `INSERT INTO jdl."driverPresence" (_id,status,online,plate,location,"lastSeenAt","locationUpdatedAt") VALUES
    ('rf1','active',true,'x',point(100.5,30),$1,$1),('rf2','active',true,'x',point(100.501,30),$1,$1)`,
    [now],
  )
  const ids = async (point = here) =>
    (await db.candidates(point, 2500, now - 60000, [], 'rf_p', now)).map((row) => row._id).sort()
  assert.deepEqual(await ids(), ['rf1', 'rf2'])
  assert.deepEqual(await ids({ longitude: 100.5, latitude: 30.5 }), [])
  // A driver holding a live offer is busy; once it lapses they are a candidate again.
  await q(
    `INSERT INTO jdl.orders (_id,"passengerOpenid",status,pickup,"pickupAddress","createdAt","expiresAt",
    "assignedTo","assignedUntil") VALUES ('rf_held','rf_p2','pending',point(100.5,30),'x',$1,$2,'rf1',$3)`,
    [now, now + 300000, now + 20000],
  )
  assert.deepEqual(await ids(), ['rf2'])
  await q('UPDATE jdl.orders SET "assignedUntil"=$1 WHERE _id=\'rf_held\'', [now - 1])
  assert.deepEqual(await ids(), ['rf1', 'rf2'])
  await q("UPDATE jdl.orders SET status='expired', \"expiredAt\"=$1 WHERE _id='rf_held'", [now])
  await db.update('orders', 'rf_held', { assignCheckedAt: now })
  // Going on duty restarts the idle clock, even for a driver whose last trip was days ago.
  await q('UPDATE jdl.drivers SET "lastTripAt"=$1,"onlineSince"=$2 WHERE _id=\'rf1\'', [now - 172800000, now])
  const fresh = (await db.candidates(here, 2500, now - 60000, [], 'rf_p', now)).find((r) => r._id === 'rf1')
  assert.equal(Number(fresh.since), now)
  await db.set('rateLimits', 'rf_old', { since: now - 7200000, count: 1 })
  await db.set('rateLimits', 'rf_new', { since: now, count: 1 })
  assert.equal(await db.clearRateLimits(now - 3600000), 1)
  assert.equal((await db.read('rateLimits', 'rf_new')).count, 1)
  await db.remove('rateLimits', 'rf_new')
  console.log('PASS assignment candidates skip drivers holding a live offer, with a spatial prefilter')
  // Two calls that rank the same drivers in opposite order never wait for each other.
  await db.runTransaction(async (one) => {
    assert.equal((await one.claimFirst('drivers', ['rf1', 'rf2']))._id, 'rf1')
    await db.runTransaction(async (two) => {
      assert.equal((await two.claimFirst('drivers', ['rf1', 'rf2']))._id, 'rf2')
      assert.equal(await one.claimFirst('drivers', ['rf2']), null)
      assert.equal(await two.claimFirst('drivers', ['rf1']), null)
    })
    assert.equal((await one.claimFirst('drivers', ['rf2', 'rf1']))._id, 'rf2')
  })
  console.log('PASS driver claims skip locked rows in rank order')
  // The cursor continues inside equal timestamps and starts the index at the cursor.
  await q(`INSERT INTO jdl.orders (_id,status,pickup,"pickupAddress","createdAt","expiresAt")
    SELECT 'page'||i,'cancelled',point(100.5,30),'x',CASE WHEN i<4 THEN 7 ELSE 6 END,8 FROM generate_series(1,5) i`)
  const older = await db.find('orders', db.command.before({ createdAt: 7, id: 'page2' }), {
    fields: ['_id'],
    sort: [
      ['createdAt', 'desc'],
      ['_id', 'desc'],
    ],
    limit: 3,
  })
  assert.deepEqual(
    older.map((row) => row._id),
    ['page1', 'page5', 'page4'],
  )
  await q("DELETE FROM jdl.orders WHERE _id LIKE 'page%'")
  console.log('PASS keyset cursor pages through equal timestamps')
  // A due call whose passenger points elsewhere is expired by the leftover pass, not left pending.
  await q(`INSERT INTO jdl.orders (_id,"passengerOpenid",status,pickup,"pickupAddress","createdAt","expiresAt") VALUES
    ('rf_o1','rf_p','pending',point(100.5,30),'x',1,2),('rf_o2','rf_p2','pending',point(100.5,30),'x',1,2)`)
  await q("UPDATE jdl.users SET \"activeOrderId\"='rf_o2' WHERE _id='rf_p2'")
  await q("INSERT INTO jdl.offers VALUES ('rf_o1','x',1,2),('rf_o2','x',1,2)")
  assert.deepEqual(await db.expireLeftovers(now, 100), ['rf_o1'])
  assert.equal((await db.read('orders', 'rf_o2')).status, 'pending')
  await q(`INSERT INTO jdl.orders (_id,"passengerOpenid",status,pickup,"pickupAddress","createdAt","expiresAt") VALUES
    ('rf_o3','rf_p','pending',point(100.5,30),'x',1,2)`)
  const swept = await sweep(db)
  assert.equal(swept.remaining, 0)
  for (const id of ['rf_o1', 'rf_o2', 'rf_o3']) assert.equal((await db.read('orders', id)).status, 'expired')
  assert.equal(await db.read('offers', 'rf_o1'), null)
  assert.equal((await db.read('users', 'rf_p2')).activeOrderId, '')
  console.log('PASS expiry drains calls with inconsistent reservations')
  // A concurrent duplicate complaint maps to a business error.
  const complaint = {
    kind: 'complaint',
    orderId: 'rf_o1',
    fromRole: 'passenger',
    fromOpenid: 'rf_p',
    category: '其他',
    content: 'x',
    status: 'open',
    createdAt: now,
  }
  await db.insert('tickets', complaint)
  const duplicate = await db.insert('tickets', complaint).catch((error) => error)
  assert.equal(duplicate.code, '23505')
  assert.equal(businessError(duplicate).code, 'STATE_CHANGED')
  // The diagnostic treats riding trips as active.
  await q(`INSERT INTO jdl.orders (_id,"passengerOpenid","driverId",status,pickup,"pickupAddress","createdAt","expiresAt",
    "acceptedAt","boardedAt") VALUES ('rf_ride','rf_p','rf1','riding',point(100.5,30),'x',1,2,1,1)`)
  await q("UPDATE jdl.users SET \"activeOrderId\"='rf_ride' WHERE _id='rf_p'")
  assert.equal((await q(diagnostic)).rows[0].missing_driver, 1)
  await q("UPDATE jdl.drivers SET \"activeOrderId\"='rf_ride' WHERE _id='rf1'")
  await q('UPDATE jdl."driverPresence" SET "activeOrderId"=\'rf_ride\' WHERE _id=\'rf1\'')
  await assertConsistent(owner)
  await q("UPDATE jdl.orders SET status='completed', \"completedAt\"=1 WHERE _id='rf_ride'")
  await q('UPDATE jdl.users SET "activeOrderId"=NULL WHERE _id=\'rf_p\'')
  await q('UPDATE jdl.drivers SET "activeOrderId"=NULL WHERE _id=\'rf1\'')
  await q('UPDATE jdl."driverPresence" SET "activeOrderId"=NULL WHERE _id=\'rf1\'')
  await assertConsistent(owner)
  console.log('PASS unique violations map to STATE_CHANGED; riding trips are checked for consistency')
  // Driver deletion through the upsert clears every personal column and hands the files to storage.
  await q("DELETE FROM jdl.\"driverPresence\" WHERE _id IN ('rf1','rf2')")
  await q("UPDATE jdl.drivers SET online=false WHERE _id IN ('rf1','rf2')")
  await q("UPDATE jdl.users SET nickname='老乙', stats='{\"orders\":1}' WHERE _id='rf_d2'")
  const removed = []
  const storage = {
    deleteFile: async ({ fileList }) => {
      removed.push(...fileList)
      return { fileList: fileList.map((fileID) => ({ fileID, status: 0 })) }
    },
  }
  for (const [kind, id] of Object.entries({
    avatar: 'cloud://env/a.jpg',
    face: 'cloud://env/p/face.jpg',
    idCard: 'cloud://env/p/id.jpg',
  }))
    await db.add('uploads', id, { kind, owner: 'rf_d2', createdAt: Date.now() })
  await db.add('feedPosts', 'rf_post', {
    kind: 'driver',
    driverId: 'rf2',
    content: '私人内容',
    status: 'published',
    createdAt: 1,
  })
  await route(db, 'rf_d2', { action: 'deleteAccount' }, storage)
  const post = await db.read('feedPosts', 'rf_post')
  assert.equal(post.status, 'withdrawn')
  assert.equal(post.content, '已注销')
  const gone = await db.read('drivers', 'rf2')
  for (const key of ['photos', 'changes', 'faceCheck', 'expiry', 'seats', 'avatar', 'tags', 'stats'])
    assert.equal(gone[key], undefined, key)
  assert.equal(gone.areaId, '')
  assert.equal(gone.status, 'deleted')
  assert.deepEqual(removed.sort(), ['cloud://env/a.jpg', 'cloud://env/p/face.jpg', 'cloud://env/p/id.jpg'])
  assert.equal(await db.read('users', 'rf_d2'), null)
  await q(
    "UPDATE jdl.users SET status='blocked', nickname='某人', stats='{}', flagged=true WHERE _id='rf_p2'",
  )
  await route(db, 'rf_p2', { action: 'deleteAccount' })
  const blocked = await db.read('users', 'rf_p2')
  assert.equal(blocked.status, 'blocked')
  assert.equal(blocked.flagged, true)
  assert.equal(blocked.nickname, undefined)
  assert.equal(blocked.stats, undefined)
  console.log('PASS account deletion erases driver papers, profile and passenger profile under upsert')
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
      try {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
      } catch (error) {
        // Windows can hold the files a moment longer. Never let that hide a failed check.
        console.warn('Left ' + folder + ': ' + error.code)
      }
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
