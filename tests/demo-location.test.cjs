// The offline demo runs on the device's real position and never swaps in a sample one.
const test = require('node:test')
const assert = require('node:assert/strict')
const storage = new Map()
let gps
let picker
let stream
let moved
let stopped = 0
global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
  removeStorageSync: (k) => storage.delete(k),
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getLocation: async () => gps(),
  chooseLocation: async () => picker(),
  startLocationUpdate: async () => stream(),
  stopLocationUpdate: () => stopped++,
  onLocationChange: (listener) => (moved = listener),
  offLocationChange: () => (moved = undefined),
}
const demo = require('../.test-build/services/demo')
const { local } = require('../.test-build/services/local')
const { position, choose, DutyTracker } = require('../.test-build/services/location')
// Changchun, far outside the sample city.
const here = { latitude: 43.88, longitude: 125.32 }
const refuse = (errMsg) => () => {
  throw { errMsg }
}

test.beforeEach(() => {
  demo.reset()
  const s = demo.load()
  demo.save({ ...s, driver: { ...s.driver, online: true } })
  gps = () => here
  stream = () => {}
  stopped = 0
  moved = undefined
})

test('the demo books from the real position and its driver can take the call', async () => {
  const p = await position()
  assert.deepEqual(p, { ...here, name: '当前位置' })
  assert.equal((await local.request('reverse', { location: p })).address, '当前位置')
  // A point dragged away is still never given a made-up address.
  const away = { ...here, latitude: here.latitude + 0.01 }
  assert.equal((await local.request('reverse', { location: away })).address, '')
  assert.equal((await local.request('availability', { location: p })).available, 1)
  await local.request('create', { requestId: 'r', pickup: p, destination: null })
  assert.equal(demo.offers(demo.load()).length, 1)
  assert.deepEqual(await position(true), p)
  assert.deepEqual(demo.load().driver.place, p)
})

test('a failed fix or picker is reported instead of showing a sample place', async () => {
  gps = refuse('getLocation:fail auth deny')
  await assert.rejects(position(), (e) => e.errMsg.includes('auth deny'))
  await assert.rejects(position(true), (e) => e.errMsg.includes('auth deny'))
  picker = refuse('chooseLocation:fail cancel')
  await assert.rejects(choose(), (e) => e.errMsg.includes('cancel'))
  picker = () => ({ ...here, name: '人民广场', address: '' })
  assert.deepEqual(await choose(), { ...here, name: '人民广场' })
})

test('the demo driver follows live updates', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  const tracker = new DutyTracker()
  t.after(() => tracker.stop())
  await tracker.start(assert.fail, () => {})
  assert.equal(demo.load().driver.place.latitude, here.latitude)
  moved({ latitude: 43.89, longitude: 125.32 })
  t.mock.timers.tick(10000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(demo.load().driver.place.latitude, 43.89)
  tracker.stop()
  assert.equal(stopped, 1)
  assert.equal(moved, undefined)
})

test('without permission for live updates the demo driver uses single real fixes', async () => {
  stream = refuse('startLocationUpdate:fail no permission')
  const tracker = new DutyTracker()
  const reported = []
  await tracker.start(assert.fail, (p) => reported.push(p))
  assert.deepEqual(reported, [{ ...here, name: '当前位置' }])
  assert.equal(moved, undefined)
  tracker.stop()
  assert.equal(stopped, 0)
})

test('a fix that never comes is a location problem, not a lost connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gps = () => new Promise(() => {})
  const failed = assert.rejects(position(true), (e) => !e.code && /定位超时/.test(e.message))
  t.mock.timers.tick(12000)
  await failed
})

test('a resting demo driver is not counted as an available taxi', async () => {
  const p = await position()
  assert.equal((await local.request('availability', { location: p })).available, 1)
  demo.save({ ...demo.load(), paused: true })
  assert.equal((await local.request('availability', { location: p })).available, 0)
})
