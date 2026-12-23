// Behaviour under a busy hour: lock order, driver claims, timer capacity and console totals.
process.env.TERMS_VERSION = 'v1'
const test = require('node:test')
const assert = require('node:assert/strict')
const assign = require('../backend/cloudfunctions/orders/booking/assign')
const { duty, pause } = require('../backend/cloudfunctions/orders/booking/fleet')
const { sweep } = require('../backend/cloudfunctions/orders/maintenance')
const { list } = require('../backend/cloudfunctions/admin/lists')
const { defaultDispatch } = require('../backend/cloudfunctions/orders/shared/areas')

const pickup = { name: '站前', latitude: 42, longitude: 129 }
const rules = { ...defaultDispatch, mode: 'assign' }

function fixture() {
  const now = Date.now()
  const driver = (n) => ({
    _id: 'd' + n,
    status: 'active',
    online: true,
    phone: '1390000000' + n,
    boundOpenid: 'u' + n,
  })
  const live = { online: true, status: 'active', lastSeenAt: now, location: pickup }
  const user = (n) => ({
    _id: 'u' + n,
    status: 'active',
    role: 'driver',
    phone: '1390000000' + n,
    driverId: 'd' + n,
    termsVersion: 'v1',
    acceptedAt: 1,
  })
  const tables = {
    users: { u1: user(1), u2: user(2) },
    drivers: { d1: driver(1), d2: driver(2) },
    driverPresence: { d1: { _id: 'd1', ...live }, d2: { _id: 'd2', ...live } },
    orders: {
      o1: {
        _id: 'o1',
        status: 'pending',
        passengerOpenid: 'p',
        pickup,
        pickupAddress: '站前',
        expiresAt: now + 300000,
        assignedTo: 'd1',
        assignedUntil: now + 20000,
      },
    },
    settings: { default: { _id: 'default', radiusMeters: 2500, dispatch: rules } },
    declines: {},
    driverBlocks: {},
    dictionary: {},
    areas: {},
  }
  const locks = []
  const repo = {
    command: { gt: (x) => (y) => y > x },
    read: async (t, id) => {
      locks.push(t + ':' + id)
      return structuredClone(tables[t][id] ?? null)
    },
    find: async (t, q) =>
      Object.values(tables[t]).filter((row) =>
        Object.entries(q).every(([k, v]) => (typeof v === 'function' ? v(row[k]) : row[k] === v)),
      ),
    update: async (t, id, values) => Object.assign(tables[t][id], values),
    set: async (t, id, values) => (tables[t][id] = { _id: id, ...values }),
    remove: async (t, id) => delete tables[t][id],
    candidates: async () => [],
  }
  return { tables, locks, repo, db: { ...repo, runTransaction: (fn) => fn(repo) } }
}

test('declining, going off duty and taking a break lock the call before the driver', async () => {
  for (const act of [
    (db) => assign.decline(db, 'u1', { id: 'o1', reason: '其他' }),
    (db) => duty(db, 'u1', { online: false }),
    (db) => pause(db, 'u1', { paused: true }),
  ]) {
    const { db, locks, tables } = fixture()
    await act(db)
    assert.ok(locks.includes('orders:o1') && locks.includes('drivers:d1'))
    assert.ok(locks.indexOf('orders:o1') < locks.indexOf('drivers:d1'), locks.join(' '))
    assert.ok(!tables.orders.o1.assignedTo)
  }
})

test('a driver locked by another booking is passed over, never waited for', async () => {
  const { repo, tables, locks } = fixture()
  repo.candidates = async () => [
    { _id: 'd1', meters: 10, score: 100, since: 0 },
    { _id: 'd2', meters: 900, score: 100, since: 0 },
  ]
  const asked = []
  repo.claimFirst = async (table, ids) => {
    asked.push(ids)
    return tables[table][ids.find((id) => id !== 'd1')] ?? null
  }
  Object.assign(tables.orders.o1, { assignedTo: '', assignedUntil: null })
  const order = { ...tables.orders.o1, id: 'o1', passenger: 'p', assignTried: [] }
  assert.equal(await assign.assignNext(repo, order, tables.settings.default, rules, Date.now()), 'd2')
  assert.deepEqual(asked, [['d1', 'd2']])
  assert.ok(!locks.includes('drivers:d1'))
})

test('the only driver nearby is still found when busy for a moment, and the wait is bounded', async () => {
  for (const freeAfter of [2, Infinity]) {
    const { repo, tables } = fixture()
    repo.candidates = async () => [{ _id: 'd2', meters: 10, score: 100, since: 0 }]
    let tries = 0
    repo.claimFirst = async () => (++tries > freeAfter ? tables.drivers.d2 : null)
    Object.assign(tables.orders.o1, { assignedTo: '', assignedUntil: null })
    const order = { ...tables.orders.o1, id: 'o1', passenger: 'p', assignTried: [] }
    const chosen = await assign.assignNext(repo, order, tables.settings.default, rules, Date.now())
    assert.equal(chosen, freeAfter === 2 ? 'd2' : '')
    assert.ok(tries <= 4)
  }
})

test('the timer passes on more than one page, tries a failing call once and stops in time', async (t) => {
  t.mock.method(console, 'error', () => {})
  const due = new Set(Array.from({ length: 450 }, (_, i) => 'o' + i))
  let running = 0
  let most = 0
  const tried = []
  const db = {
    pool: { options: { max: 4 } },
    staleAssignments: async (_now, limit) => [...due].slice(0, limit),
    runTransaction: async (fn) => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setImmediate(resolve))
      try {
        return await fn({
          read: async (_table, id) => {
            tried.push(id)
            if (id === 'o7') throw Object.assign(Error('boom'), { code: '57014' })
            due.delete(id)
            return null
          },
        })
      } finally {
        running--
      }
    },
  }
  assert.deepEqual(await assign.sweepAssignments(db), { passed: 0, assignFailures: 1 })
  assert.equal(tried.length, 450)
  assert.deepEqual([...due], ['o7'])
  assert.equal(most, 3)
  // Each call now takes a second of clock time: the pass ends near its budget, not after all of them.
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  tried.length = 0
  for (let i = 0; i < 450; i++) due.add('x' + i)
  const { runTransaction } = db
  db.runTransaction = (fn) => {
    clock += 1000
    return runTransaction(fn)
  }
  await assign.sweepAssignments(db)
  assert.ok(tried.length >= 8 && tried.length < 12, String(tried.length))
})

test('a call another request holds for a moment is not reported as stuck', async (t) => {
  const errors = []
  t.mock.method(console, 'error', (line) => errors.push(line))
  for (const [age, reported] of [
    [1000, false],
    [180000, true],
  ]) {
    const order = { _id: 'held', status: 'pending', expiresAt: Date.now() - age }
    await sweep({
      command: { lte: (x) => (y) => y <= x },
      expireBatch: async () => 0,
      expireLeftovers: async () => [],
      count: async () => 1,
      find: async (table, q) => (table === 'orders' && q.expiresAt(order.expiresAt) ? [order] : []),
    })
    assert.equal(
      errors.some((line) => line.includes('expiry.stuck')),
      reported,
    )
  }
})

test('order totals are counted once per filter and scope for a short while', async () => {
  const counted = []
  const db = {
    command: { and: (q) => q, or: (q) => q, in: (v) => v, before: (v) => v },
    find: async () => [],
    count: async (table) => {
      counted.push(table)
      if (counted.length === 1) throw Error('down')
      return counted.length
    },
  }
  const orders = (now, extra = {}, scope = []) =>
    list(db, 'staff', { action: 'orders', ...extra }, now, scope).then((r) => r.total)
  await assert.rejects(orders(1000), /down/)
  assert.equal(await orders(1000), 2)
  assert.equal(await orders(9000), 2)
  assert.equal(await orders(9000, { filter: { status: 'completed' } }), 3)
  assert.equal(await orders(9000, {}, ['A']), 4)
  // Turning pages reuses the total for longer than a refresh of the first page.
  assert.equal(await orders(40000, { before: { id: 'o', createdAt: 5 } }), 2)
  assert.equal(await orders(40000), 5)
})
