const test = require('node:test')
const assert = require('node:assert/strict')
const { Subscription } = require('../.test-build/services/subscription')
const { cell, cellsAround, distance } = require('../.test-build/shared/domain/dispatch')

test('failed watchers back off and stale callbacks cannot close a replacement', (t) => {
  let now = 1000,
    opens = 0,
    closed = 0,
    wakes = 0,
    fail
  t.mock.method(Date, 'now', () => now)
  // Failure wakeups are spread over the backoff window; run them when they are scheduled.
  t.mock.method(global, 'setTimeout', (callback) => {
    callback()
    return 0
  })
  const feed = new Subscription()
  const ensure = () =>
    feed.ensure(
      'same',
      (_, failed) => {
        opens++
        fail = failed
        return () => closed++
      },
      () => wakes++,
    )
  ensure()
  const stale = fail
  fail()
  ensure()
  assert.equal(opens, 1)
  assert.equal(closed, 1)
  now += 6000
  ensure()
  stale()
  assert.ok(feed.active)
  assert.equal(wakes, 1)
  fail()
  now += 6000
  ensure()
  assert.equal(opens, 2)
  now += 5000
  ensure()
  assert.equal(opens, 3)
  feed.stop()
  fail()
  assert.equal(closed, 3)
  assert.equal(wakes, 2)
})

test('synchronous subscription failure disposes the returned handle', () => {
  let closed = 0
  const feed = new Subscription()
  feed.ensure(
    'a',
    (_, failed) => {
      failed()
      return () => closed++
    },
    () => {},
  )
  assert.equal(feed.active, false)
  assert.equal(closed, 1)
})

test('local five-character cells cover every in-range driver with fewer irrelevant wakeups', () => {
  const at = (x, y) => ({ latitude: 42.9 + y / 111.195, longitude: 129.5 + x / 81.45 })
  let eligible = 0,
    wakes = 0
  for (let x = -10; x < 10; x++)
    for (let y = -10; y < 10; y++) {
      const d = at(x + 0.25, y + 0.25),
        cells = cellsAround(d, 2500)
      assert.ok(cells.length > 0 && cells.length <= 9)
      for (let a = -10; a < 10; a++)
        for (let b = -10; b < 10; b++) {
          const p = at(a + 0.5, b + 0.5),
            match = cells.includes(cell(p))
          if (match) wakes++
          if (distance(d, p) <= 2500) {
            eligible++
            assert.ok(match)
          }
        }
    }
  assert.ok(eligible > 0 && wakes < eligible * 5)
})

test('dashboard shares in-flight reads, refreshes after ten seconds and drops failed reads', async () => {
  const { dashboard } = require('../backend/cloudfunctions/admin/trips/dashboard')
  let counts = 0,
    broken = true
  const db = {
    command: { gte() {}, lt() {}, and() {}, lte() {}, or() {}, in() {} },
    dailyCalls: async () => {
      counts++
      if (broken) throw Error('offline')
      return { calls: 0, cancelled: 0, accepted: 0, waiting: 0 }
    },
  }
  await assert.rejects(dashboard(db, 100), /offline/)
  broken = false
  counts = 0
  const [one, two] = await Promise.all([dashboard(db, 101), dashboard(db, 102)])
  assert.equal(one, two)
  const base = counts
  assert.equal(base, 1)
  await dashboard(db, 1000)
  assert.equal(counts, base)
  await dashboard(db, 10101)
  assert.equal(counts, base * 2)
})
test('viewport uses a PostgreSQL spatial predicate and rejects malformed bounds', () => {
  const { viewport } = require('../backend/cloudfunctions/admin/trips/dispatch')
  const db = require('../backend/cloudfunctions/admin/shared/postgres/index.cjs')
  const bounds = { west: 129, east: 130, north: 43, south: 42 }
  assert.ok(viewport(db, bounds))
  assert.throws(() => viewport(db, { ...bounds, east: 128 }))
  assert.throws(() => viewport(db, { ...bounds, north: NaN }))
})
test('API contracts reject incomplete accept and malformed actions before domain execution', () => {
  const { validCommand } = require('../backend/cloudfunctions/orders/shared/contracts')
  for (const value of [
    null,
    [],
    {},
    { action: 'accept', id: '1' },
    { action: '__proto__' },
    { action: 'duty', online: 1 },
  ])
    assert.equal(validCommand(value), false)
})

test('dashboard rounds rates, preserves zeroes and expires at China midnight', async () => {
  const { dashboard } = require('../backend/cloudfunctions/admin/trips/dashboard')
  const midnight = Date.parse('2026-01-01T00:00:00+08:00')
  const starts = []
  const db = {
    command: { gte() {}, lt() {}, and() {}, lte() {}, or() {}, in() {} },
    dailyCalls: async (start, now, counts) => {
      assert.ok(counts.overdue)
      starts.push(start)
      return { overdue: 0, calls: 3, cancelled: 1, accepted: 2, waiting: 1, oldest: now - 5999, ms: 1500 }
    },
  }
  const data = await dashboard(db, midnight - 1)
  assert.equal(data.acceptanceRate, 66.7)
  assert.equal(data.cancellationRate, 33.3)
  assert.equal(data.acceptanceSeconds, 2)
  assert.equal(data.longestWaitSeconds, 5)
  assert.equal(data.overdue, 0)
  await dashboard(db, midnight)
  assert.deepEqual(starts, [midnight - 86400000, midnight])
})

test('one dashboard query binds values and includes every metric', async () => {
  const { dashboard } = require('../backend/cloudfunctions/admin/trips/dashboard')
  const { repository } = require('../backend/cloudfunctions/admin/shared/postgres/index.cjs')
  const statements = []
  const db = repository({
    async query(sql, params) {
      statements.push({ sql, params })
      return { rows: [{ calls: 0, waiting: 0, cancelled: 0, accepted: 0 }] }
    },
  })
  const now = Date.parse('2026-05-20T12:00:00+08:00')
  await dashboard(db, now)
  assert.equal(statements.length, 1)
  const [{ sql, params }] = statements
  for (const metric of [
    'delayed',
    'expiryBacklog',
    'overdue',
    'pending',
    'online',
    'available',
    'completed',
    'expired',
  ])
    assert.ok(sql.includes('AS "' + metric + '"'))
  assert.ok(params.includes(now - 60000))
  assert.ok(!sql.includes(String(now)))
  await dashboard(db, now, ['north'])
  assert.equal(statements.length, 2)
  assert.deepEqual(statements[1].params[2], ['north'])
  assert.doesNotMatch(statements[1].sql, /north|LIMIT/i)
  assert.match(statements[1].sql, /FROM jdl.drivers WHERE "areaId"/)
})
