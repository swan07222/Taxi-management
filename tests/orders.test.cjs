process.env.TERMS_VERSION = 'v1'
const test = require('node:test'),
  assert = require('node:assert/strict')
const { handle } = require('../backend/cloudfunctions/orders/booking/service')
const pickup = { name: '广场', latitude: 42, longitude: 129 }
const create = { action: 'create', requestId: 'request1', pickup }
const point = ({ latitude, longitude }) => ({ latitude, longitude })
// Optimistic transaction substitute. A conflicting commit reruns the handler on fresh data.
function fixture() {
  const data = {
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    users: {},
    orders: {},
    driverPresence: {},
    drivers: {},
    offers: {},
    driverBlocks: {},
  }
  for (const id of ['r1', 'r2', 'd1', 'd2']) {
    const driver = id.startsWith('d')
    data.users[id] = {
      role: driver ? 'driver' : 'passenger',
      termsVersion: 'v1',
      acceptedAt: 1,
      phone: id,
      status: 'active',
      driverId: driver ? id : '',
    }
    if (driver) data.driverPresence[id] = { lastSeenAt: 100, location: point(pickup), activeOrderId: '' }
    if (driver)
      data.drivers[id] = {
        _id: id,
        status: 'active',
        boundOpenid: id,
        phone: id,
        online: true,
        lastSeenAt: 100,
        location: point(pickup),
      }
  }
  let version = 0
  async function send(uid, event, now = 100) {
    for (let i = 0; i < 5; i++) {
      const start = version,
        s = structuredClone(data)
      const repo = {
        point,
        read: async (table, id) => structuredClone(s[table][id]),
        update: async (table, id, patch) => Object.assign(s[table][id], patch),
        set: async (table, id, row) => {
          s[table][id] = { ...row, _id: id }
        },
        remove: async (table, id) => {
          delete s[table][id]
        },
        insert: async (table, row) => {
          const id = 'o' + Object.keys(s[table]).length
          s[table][id] = { ...row, _id: id }
          return id
        },
      }
      const result = await handle(repo, uid, event, typeof now === 'function' ? now : () => now)
      if (start !== version) continue
      Object.assign(data, s)
      version++
      return result
    }
    throw Error('Too many retries')
  }
  return { data, send }
}
test('SQL geographic points and GeoJSON decode to the same pickup', async () => {
  const { send, data } = fixture()
  const { id } = await send('r1', create)
  assert.deepEqual((await send('r1', { action: 'get', id })).pickup, pickup)
  data.orders[id].pickup = { type: 'Point', coordinates: [129, 42] }
  assert.deepEqual((await send('r1', { action: 'get', id })).pickup, pickup)
})
test('a booking or presence deadline can pass while the acceptance waits for settings', async () => {
  const { data, send } = fixture()
  const { id } = await send('r1', create)
  const accept = { action: 'accept', id, location: pickup }
  const times = [100, 60101]
  await assert.rejects(
    send('d1', accept, () => times.shift()),
    { code: 'OUT_OF_RANGE' },
  )
  assert.equal(data.orders[id].status, 'pending')
  const deadline = data.orders[id].expiresAt
  data.driverPresence.d1.lastSeenAt = deadline - 1000
  times.push(deadline - 1, deadline)
  assert.equal((await send('d1', accept, () => times.shift())).status, 'expired')
  assert.equal(data.users.r1.activeOrderId, '')
  assert.equal(data.offers[id], undefined)
  assert.ok(!data.drivers.d1.activeOrderId)
})
test('only one driver wins, losing driver cannot read contact', async () => {
  const { data, send } = fixture()
  const { id } = await send('r1', create)
  const attempts = await Promise.allSettled(['d1', 'd2'].map((d) => send(d, { action: 'accept', id })))
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  const winner = data.orders[id].driverId
  assert.equal((await send(winner, { action: 'get', id })).phone, 'r1')
  await assert.rejects(send(winner === 'd1' ? 'd2' : 'd1', { action: 'get', id }))
  await send(winner, { action: 'arrive', id })
  await send(winner, { action: 'board', id })
  await send(winner, { action: 'complete', id })
  assert.equal(data.drivers[winner].activeOrderId, '')
  assert.equal(data.users.r1.activeOrderId, '')
  assert.equal((await send(winner, { action: 'get', id })).phone, undefined)
})
test('one driver cannot grab two calls at once', async () => {
  const { send, data } = fixture()
  const orders = await Promise.all(['r1', 'r2'].map((uid) => send(uid, create)))
  const result = await Promise.allSettled(orders.map(({ id }) => send('d1', { action: 'accept', id })))
  assert.equal(result.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(Object.values(data.orders).filter((o) => o.status === 'pending').length, 1)
})
test('one active order per passenger and idempotent retry', async () => {
  const { send, data } = fixture()
  const [a, b] = await Promise.all([send('r1', create), send('r1', create)])
  assert.equal(a.id, b.id)
  assert.equal(Object.keys(data.orders).length, 1)
  await assert.rejects(send('r1', { ...create, requestId: 'request2' }))
})
test('driver identity, presence and distance checked server side', async () => {
  const { send, data } = fixture()
  const { id } = await send('r1', create)
  await assert.rejects(send('r2', { action: 'accept', id, driverId: 'd1', role: 'driver' }))
  await assert.rejects(send('d1', { action: 'accept', id }, 61000))
  data.driverPresence.d1.location = point({ ...pickup, latitude: 45 })
  await assert.rejects(send('d1', { action: 'accept', id, pickup }))
  data.drivers.d2.status = 'disabled'
  await assert.rejects(send('d2', { action: 'accept', id }))
  data.users.r2.status = 'blocked'
  await assert.rejects(send('r2', create))
})
test('cancellation racing acceptance cannot leave a stale reservation', async () => {
  const { send, data } = fixture()
  const { id } = await send('r1', create)
  await Promise.allSettled([send('r1', { id, action: 'cancel' }), send('d1', { id, action: 'accept' })])
  assert.equal(data.orders[id].status, 'cancelled')
  assert.ok(!data.drivers.d1.activeOrderId && !data.users.r1.activeOrderId)
})
test('expiry releases the passenger even without a running client', async () => {
  const { send, data } = fixture()
  const { id, expiresAt } = await send('r1', create)
  const next = await send('r1', { ...create, requestId: 'request2' }, expiresAt)
  assert.equal(data.orders[id].status, 'expired')
  assert.equal(data.users.r1.activeOrderId, next.id)
})

test('offer feed holds only a grid cell and is withdrawn once taken', async () => {
  const { data, send } = fixture()
  const { id } = await send('r1', create)
  assert.deepEqual(Object.keys(data.offers[id]).sort(), ['_id', 'cell', 'createdAt', 'expiresAt'])
  assert.equal(data.offers[id].cell.length, 5)
  await send('d1', { action: 'accept', id, location: pickup })
  assert.equal(data.offers[id], undefined)
})
test('passengers cannot flood drivers with calls or call-and-cancel loops', async () => {
  const { send } = fixture()
  let now = 1000
  for (let i = 0; i < 3; i++) {
    const { id } = await send('r1', { ...create, requestId: 'cancel-loop-' + i }, now)
    await send('r1', { action: 'cancel', id }, now + 1)
    now += 10
  }
  await assert.rejects(
    send('r1', { ...create, requestId: 'cancel-loop-x' }, now),
    (e) => e.code === 'RATE_LIMITED',
  )
  const later = now + 31 * 60000
  const { id } = await send('r1', { ...create, requestId: 'after-wait' }, later)
  assert.ok(id)
})
test('business errors carry stable codes', async () => {
  const { send } = fixture()
  const { id } = await send('r1', create)
  await send('d1', { action: 'accept', id, location: pickup })
  await assert.rejects(
    send('d2', { action: 'accept', id, location: pickup }),
    (e) => e.code === 'ORDER_TAKEN',
  )
})

test('delayed booking retries after a later cancellation return the original ticket', async () => {
  const { send, data } = fixture()
  const first = await send('r1', create)
  await send('r1', { action: 'cancel', id: first.id })
  const second = await send('r1', { ...create, requestId: 'request2' })
  await send('r1', { action: 'cancel', id: second.id })
  assert.equal((await send('r1', create)).id, first.id)
  assert.equal(Object.keys(data.orders).length, 2)
})

test('a missing settings document does not prevent completing a reserved trip', async () => {
  const { send, data } = fixture()
  const { id } = await send('r1', create)
  await send('d1', { action: 'accept', id })
  delete data.settings.default
  assert.equal((await send('r1', create)).id, id)
  assert.equal((await send('d1', { action: 'accept', id })).status, 'accepted')
  await send('d1', { action: 'arrive', id })
  await send('d1', { action: 'board', id })
  await send('d1', { action: 'complete', id })
  assert.equal((await send('r1', { action: 'get', id })).status, 'completed')
  await assert.rejects(send('r2', create), { code: 'NOT_CONFIGURED' })
  await assert.rejects(send('r1', { action: 'get', id: 'unknown' }), { code: 'STATE_CHANGED' })
})

test('late completion is scoped to the original driver and leaves a new reservation intact', async () => {
  const { send, data } = fixture()
  const first = await send('r1', create)
  for (const action of ['accept', 'arrive', 'board', 'complete']) await send('d1', { action, id: first.id })
  const next = await send('r2', create)
  await send('d1', { action: 'accept', id: next.id })
  assert.equal((await send('d1', { action: 'complete', id: first.id })).status, 'completed')
  await assert.rejects(send('d2', { action: 'complete', id: first.id }))
  assert.equal(data.drivers.d1.activeOrderId, next.id)
  assert.equal(data.orders[next.id].status, 'accepted')
})

test('stale reservations never disclose live contact information', async () => {
  const { send, data } = fixture()
  const { id } = await send('r1', create)
  await send('d1', { action: 'accept', id })
  data.drivers.d1.activeOrderId = 'another'
  for (const uid of ['d1', 'r1'])
    await assert.rejects(send(uid, { action: 'get', id }), { code: 'STATE_CHANGED' })
})
