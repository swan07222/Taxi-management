const test = require('node:test'),
  assert = require('node:assert/strict')
const { handle } = require('../cloudfunctions/orders/service')
const pickup = { name: '广场', latitude: 42, longitude: 129 }
const create = { action: 'create', requestId: 'request1', pickup }
const sdk = require('../cloudfunctions/orders/node_modules/wx-server-sdk')
sdk.init({ env: sdk.DYNAMIC_CURRENT_ENV })
const db = sdk.database()
const point = (p) => new db.Geo.Point(p.longitude, p.latitude)
// Optimistic transaction substitute. A conflicting commit reruns the handler on fresh data.
function fixture() {
  const data = {
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    users: {},
    orders: {},
    drivers: {},
    offers: {},
  }
  for (const id of ['r1', 'r2', 'd1', 'd2']) {
    const driver = id.startsWith('d')
    data.users[id] = {
      role: driver ? 'driver' : 'passenger',
      phone: id,
      status: 'active',
      driverId: driver ? id : '',
    }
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
      const result = await handle(repo, uid, event, now)
      if (start !== version) continue
      Object.assign(data, s)
      version++
      return result
    }
    throw Error('Too many retries')
  }
  return { data, send }
}
test('SDK geographic points and GeoJSON decode to the same pickup', async () => {
  const { send, data } = fixture()
  const { id } = await send('r1', create)
  assert.deepEqual((await send('r1', { action: 'get', id })).pickup, pickup)
  data.orders[id].pickup = { type: 'Point', coordinates: [129, 42] }
  assert.deepEqual((await send('r1', { action: 'get', id })).pickup, pickup)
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
  data.drivers.d1.location = point({ ...pickup, latitude: 45 })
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
  assert.equal(data.offers[id].cell.length, 4)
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
  await assert.rejects(send('r1', { ...create, requestId: 'cancel-loop-x' }, now), (e) => e.code === 'RATE_LIMITED')
  const later = now + 31 * 60000
  const { id } = await send('r1', { ...create, requestId: 'after-wait' }, later)
  assert.ok(id)
})
test('business errors carry stable codes', async () => {
  const { send } = fixture()
  const { id } = await send('r1', create)
  await send('d1', { action: 'accept', id, location: pickup })
  await assert.rejects(send('d2', { action: 'accept', id, location: pickup }), (e) => e.code === 'ORDER_TAKEN')
})
