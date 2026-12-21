const test = require('node:test')
const assert = require('node:assert/strict')
const demo = require('../.test-build/services/demo')
const {
  eligible,
  change,
  validPlace,
  newOrder,
  redispatchReasons,
} = require('../.test-build/shared/domain/dispatch')
const storage = new Map()
global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
}
function role(role) {
  demo.save({ ...demo.load(), role })
}
// A fresh demo starts off duty; these rules are about a driver who tapped 开始接单.
test.beforeEach(() => {
  demo.reset()
  const s = demo.load()
  demo.save({ ...s, driver: { ...s.driver, online: true } })
})
test('demo pickup names round-trip and unmapped points never get a made-up street', async () => {
  const { local } = require('../.test-build/services/local')
  for (const location of demo.places) {
    assert.equal((await local.request('reverse', { location })).address, location.name)
  }
  for (const location of [
    { latitude: 42.9, longitude: 129.5 },
    { latitude: 42, longitude: 129 },
  ]) {
    assert.equal((await local.request('reverse', { location })).address, '')
  }
})
test('an in-range pickup just across a cell edge wakes the driver', () => {
  const { cellsAround, cell, distance } = require('../.test-build/shared/domain/dispatch')
  const point = { latitude: 42.1875 - ((2499 / 6371000) * 180) / Math.PI, longitude: 129 }
  const pickup = { latitude: 42.187501, longitude: 129 }
  assert.ok(distance(point, pickup) < 2500)
  assert.notEqual(cell(point), cell(pickup))
  assert.ok(cellsAround(point, 2500).includes(cell(pickup)))
})
test('radius is inclusive and checked before rounding', () => {
  const d = demo.load().driver
  d.place = { latitude: 0, longitude: 0, name: 'origin' }
  for (const m of [2499, 2500, 2500.1, 2501]) {
    assert.equal(eligible(d, { ...d.place, latitude: ((m / 6371000) * 180) / Math.PI }, 2500), m <= 2500)
  }
})
test('only available drivers get pickup offers', () => {
  demo.call()
  const s = demo.load()
  assert.equal(demo.offers(s).length, 1)
  for (const patch of [
    { online: false },
    { activeId: 'other' },
    { enabled: false },
    { place: { latitude: 0, longitude: 0 } },
  ]) {
    assert.deepEqual(demo.offers({ ...s, driver: { ...s.driver, ...patch } }), [])
  }
})
test('pickup survives reloading, no destination needed, duplicate call blocked', () => {
  demo.call()
  const o = demo.load().orders[0]
  assert.equal(o.destination, null)
  assert.throws(() => demo.call())
  assert.throws(() => demo.act(o.id, 'accept'))
  role('driver')
  demo.act(o.id, 'accept')
  assert.deepEqual(demo.offers(demo.load()), [])
  role('passenger')
  assert.throws(() => demo.act(o.id, 'complete'))
  role('driver')
  demo.act(o.id, 'arrive')
  role('passenger')
  assert.equal(demo.load().orders[0].status, 'arrived')
  role('driver')
  assert.throws(() => demo.act(o.id, 'complete'))
  demo.act(o.id, 'board')
  demo.act(o.id, 'complete')
  assert.equal(demo.load().driver.activeId, '')
  assert.equal(demo.today(demo.load()), 1)
})
test('reason required for driver cancellation, retry retains both stops', () => {
  demo.save({ ...demo.load(), destination: demo.places[2] })
  demo.call()
  const o = demo.load().orders[0]
  role('driver')
  demo.act(o.id, 'accept')
  assert.throws(() => demo.act(o.id, 'cancel'))
  // 乘客要求取消 ends the call; a breakdown would hand it to another driver instead.
  demo.act(o.id, 'cancel', '乘客要求取消')
  role('passenger')
  demo.call()
  assert.deepEqual(demo.load().orders[0].destination, demo.places[2])
})
test('a breakdown before boarding returns the call to pending for another driver', () => {
  demo.call()
  const o = demo.load().orders[0]
  role('driver')
  demo.act(o.id, 'accept')
  demo.act(o.id, 'cancel', redispatchReasons[0])
  const s = demo.load()
  assert.equal(s.orders[0].status, 'pending')
  assert.equal(s.orders[0].driverId, '')
  assert.equal(s.driver.activeId, '')
  assert.equal(s.redispatched[o.id], true)
  // The driver who handed it back is not offered it again.
  assert.deepEqual(demo.offers(s), [])
})
test('boarding needs 已到达 first, and the demo arrives without a GPS distance check', () => {
  demo.call()
  const o = demo.load().orders[0]
  role('driver')
  demo.act(o.id, 'accept')
  assert.throws(() => demo.act(o.id, 'board'), { code: 'STATE_CHANGED' })
  demo.act(o.id, 'arrive')
  demo.act(o.id, 'board')
  assert.equal(demo.load().orders[0].status, 'riding')
})
test('demo errors carry stable codes for the controllers', () => {
  demo.call()
  assert.throws(() => demo.call(), { code: 'ACTIVE_ORDER' })
  assert.throws(() => demo.act('missing', 'accept'), { code: 'STATE_CHANGED' })
})
test('passenger cancellation frees the driver', () => {
  demo.call()
  const o = demo.load().orders[0]
  role('driver')
  demo.act(o.id, 'accept')
  role('passenger')
  demo.act(o.id, 'cancel')
  assert.equal(demo.load().driver.activeId, '')
})
test('expiry works after a restart and prevents late grabs', () => {
  demo.call()
  const s = demo.load(),
    o = s.orders[0]
  assert.equal(o.expiresAt - o.createdAt, 300000)
  assert.equal(change(o, 'accept', 'driver', s.driver, o.expiresAt, 2500).status, 'expired')
  o.expiresAt = Date.now() - 1
  demo.save(s)
  assert.equal(demo.load().orders[0].status, 'expired')
  demo.call()
})
test('rejects invalid points and self-grabs', () => {
  const p = demo.places[0],
    d = demo.load().driver
  assert.equal(validPlace({ ...p, longitude: Infinity }), false)
  assert.throws(() => newOrder('o', 'p', { ...p, name: '' }, null, 1, 300))
  assert.throws(() => change(newOrder('o', 'p', p, null, 1, 300), 'accept', 'p', d, 2, 2500))
})
test('demo runs in preview and trial versions, never in a published one', () => {
  for (const envVersion of ['develop', 'release', 'trial']) {
    wx.getAccountInfoSync = () => ({ miniProgram: { envVersion } })
    assert.equal(demo.enabled(), envVersion !== 'release')
  }
})
test('the local adapter mirrors the server rules the screens depend on', async () => {
  const { local } = require('../.test-build/services/local')
  demo.call()
  const o = demo.load().orders[0]
  role('driver')
  await local.request('accept', { id: o.id, location: demo.load().driver.place })
  await assert.rejects(local.request('duty', { online: false }), { code: 'ACTIVE_ORDER' })
  role('passenger')
  const accepted = await local.request('get', { id: o.id })
  assert.ok(accepted.freeCancelUntil > accepted.acceptedAt)
  await local.request('cancel', { id: o.id, reason: '叫错地点' })
  assert.equal(demo.load().orders[0].reason, '叫错地点')
  await assert.rejects(local.request('contact', { id: o.id }), { code: 'STATE_CHANGED' })
  assert.deepEqual(await local.request('sos', { incidentId: 'local-test' }), {
    received: true,
    reporter: local.role(),
  })
  assert.equal((await local.request('application', {})).status, 'none')
})

test('local settlement rejects combined extras before changing the trip or storing charges', async () => {
  const { local } = require('../.test-build/services/local')
  demo.call()
  const { id } = demo.load().orders[0]
  role('driver')
  for (const action of ['accept', 'arrive', 'board']) demo.act(id, action)
  const finish = (amount) =>
    local.request('complete', {
      id,
      extras: [
        { reason: '停车费', amount: 5000 },
        { reason: '过路费', amount },
      ],
    })
  await assert.rejects(finish(6000), { code: 'INVALID' })
  await assert.rejects(finish(5001), { code: 'INVALID' })
  assert.equal(demo.load().orders[0].status, 'riding')
  assert.equal(demo.load().extras?.[id], undefined)
  await finish(5000)
  await assert.rejects(finish(5000))
  assert.equal(demo.load().extras[id].length, 2)
})
