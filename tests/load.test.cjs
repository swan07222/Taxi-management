process.env.TERMS_VERSION = 'v1'
const test = require('node:test')
const assert = require('node:assert/strict')
const { handle } = require('../backend/cloudfunctions/orders/booking/service')

const size = Number(process.env.LOCAL_LOAD_SIZE || 1000)
assert.ok(Number.isSafeInteger(size) && size >= 2 && size <= 10000)
const pickup = { name: '广场', latitude: 42, longitude: 129 }
const booking = { action: 'create', pickup, requestId: 'booking-1' }

// Immutable rows act as document versions. Stage writes until commit and replay
// conflicting transactions on a fresh snapshot, including absent-document reads.
function workload(size) {
  const tables = {
    settings: new Map([['default', { radiusMeters: 2500, orderTimeoutSeconds: 300 }]]),
    users: new Map(),
    orders: new Map(),
    drivers: new Map(),
    driverPresence: new Map(),
    offers: new Map(),
    driverBlocks: new Map(),
  }
  const riders = Array.from({ length: size }, (_, i) => 'p' + i)
  const drivers = Array.from({ length: size }, (_, i) => 'd' + i)
  for (const uid of riders)
    tables.users.set(uid, {
      termsVersion: 'v1',
      acceptedAt: 1,
      status: 'active',
      phone: uid,
      role: 'passenger',
    })
  for (const uid of drivers) {
    tables.users.set(uid, {
      termsVersion: 'v1',
      acceptedAt: 1,
      status: 'active',
      phone: uid,
      role: 'driver',
      driverId: uid,
    })
    tables.driverPresence.set(uid, { lastSeenAt: 100, location: pickup, activeOrderId: '' })
    tables.drivers.set(uid, {
      _id: uid,
      status: 'active',
      phone: uid,
      boundOpenid: uid,
      online: true,
      lastSeenAt: 100,
      location: pickup,
    })
  }
  let serial = 0,
    conflicts = 0
  async function send(uid, input, failAt = '') {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reads = new Map(),
        writes = new Map()
      function read(table, id) {
        const key = table + '/' + id
        if (writes.has(key)) return writes.get(key).row
        if (!reads.has(key)) reads.set(key, { table, id, row: tables[table].get(id) })
        return reads.get(key).row
      }
      function stage(table, id, row) {
        read(table, id)
        if (table === failAt) throw Error('injected write fault')
        writes.set(table + '/' + id, { table, id, row })
      }
      const repo = {
        read: async (table, id) => structuredClone(read(table, id)),
        point: (p) => ({ latitude: p.latitude, longitude: p.longitude }),
        set: async (table, id, data) => stage(table, id, { ...data, _id: id }),
        remove: async (table, id) => stage(table, id, undefined),
        update: async (table, id, data) => {
          const row = read(table, id)
          assert.ok(row)
          stage(table, id, { ...row, ...data })
        },
        insert: async (table, data) => {
          const id = 'o' + ++serial
          stage(table, id, { _id: id, ...data })
          return id
        },
      }
      const result = await handle(repo, uid, input, () => 100)
      if ([...reads.values()].some(({ table, id, row }) => tables[table].get(id) !== row)) {
        conflicts++
        continue
      }
      for (const { table, id, row } of writes.values()) {
        if (row) tables[table].set(id, row)
        else tables[table].delete(id)
      }
      return result
    }
    throw Error('retry budget exhausted')
  }
  return { send, tables, riders, drivers, conflicts: () => conflicts }
}

test(size + ' passengers retry concurrently, then drivers finish the trips after lost replies', async (t) => {
  const { send, tables, riders, drivers, conflicts } = workload(size)
  const tickets = await Promise.all(
    riders.map(async (uid) => {
      const [a, b] = await Promise.all([send(uid, booking), send(uid, booking)])
      assert.deepEqual(a, b)
      return a
    }),
  )
  assert.equal(tables.orders.size, size)
  assert.equal(tables.offers.size, size)
  assert.ok(conflicts() >= size)
  for (const action of ['accept', 'arrive', 'board', 'complete']) {
    await Promise.all(
      drivers.map(async (uid, i) => {
        const input = { action, id: tickets[i].id }
        const first = await send(uid, input)
        const retry = await send(uid, input)
        assert.equal(retry.status, first.status)
        assert.ok(!retry.notify)
      }),
    )
  }
  assert.equal(tables.offers.size, 0)
  for (const order of tables.orders.values()) assert.equal(order.status, 'completed')
  for (const row of [...tables.users.values(), ...tables.drivers.values()]) assert.ok(!row.activeOrderId)
  t.diagnostic('Transaction conflicts replayed: ' + conflicts())
})

test(size + ' drivers race for the same booking with only one reservation', async () => {
  const { send, tables, drivers } = workload(size)
  const { id } = await send('p0', booking)
  const results = await Promise.allSettled(drivers.map((uid) => send(uid, { action: 'accept', id })))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code, 'ORDER_TAKEN')
  const busy = [...tables.drivers.values()].filter((d) => d.activeOrderId)
  assert.equal(busy.length, 1)
  assert.equal(busy[0]._id, tables.orders.get(id).driverId)
  assert.equal(tables.offers.size, 0)
})

test('failed writes roll back and repeated cancellation counts once', async () => {
  const { send, tables } = workload(1)
  await assert.rejects(send('p0', booking, 'users'), /injected/)
  assert.equal(tables.orders.size + tables.offers.size, 0)
  const { id } = await send('p0', booking)
  await assert.rejects(send('d0', { action: 'accept', id }, 'drivers'), /injected/)
  assert.equal(tables.orders.get(id).status, 'pending')
  assert.ok(tables.offers.has(id))
  const cancel = { action: 'cancel', id }
  await Promise.all([send('p0', cancel), send('p0', cancel)])
  assert.equal(tables.users.get('p0').cancels.length, 1)
})

test('one driver competing for ' + size + ' different trips cannot strand losing reservations', async () => {
  const { send, tables, riders } = workload(size)
  const tickets = await Promise.all(riders.map((uid) => send(uid, booking)))
  const results = await Promise.allSettled(tickets.map(({ id }) => send('d0', { action: 'accept', id })))
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code, 'OUT_OF_RANGE')
  assert.equal(tables.offers.size, size - 1)
  for (const order of tables.orders.values()) {
    assert.equal(tables.users.get(order.passengerOpenid).activeOrderId, order._id)
    const won = order._id === tables.drivers.get('d0').activeOrderId
    assert.equal(order.status, won ? 'accepted' : 'pending')
    assert.equal(tables.offers.has(order._id), !won)
  }
})
