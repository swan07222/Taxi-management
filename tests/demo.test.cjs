const test = require('node:test')
const assert = require('node:assert/strict')
const demo = require('../.test-build/services/demo')
const { eligible, change, validPlace, newOrder, reasons } = require('../.test-build/shared/domain/dispatch')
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
  demo.act(o.id, 'cancel', reasons[0])
  role('passenger')
  demo.call()
  assert.deepEqual(demo.load().orders[0].destination, demo.places[2])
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
test('demo restricted to development builds', () => {
  for (const envVersion of ['develop', 'release', 'trial']) {
    wx.getAccountInfoSync = () => ({ miniProgram: { envVersion } })
    assert.equal(demo.enabled(), envVersion === 'develop')
  }
})
