const test = require('node:test')
const assert = require('node:assert/strict')
// No demo backend and no cloud: these tests only need the pure functions.
global.wx = { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) }
const { deadline } = require('../.test-build/services/api')
const passenger = require('../.test-build/pages/passenger/view')
const driver = require('../.test-build/pages/driver/view')

const pickup = { latitude: 42.9, longitude: 129.5, name: '南门' }
const session = { radius: 2500, driver: { count: 3 } }

test('a read that never answers fails with a retryable error', async () => {
  await assert.rejects(deadline(new Promise(() => {}), 5), { code: 'NETWORK', message: '连接超时，请重试' })
  assert.equal(await deadline(Promise.resolve('ok'), 5), 'ok')
  await assert.rejects(deadline(Promise.reject(new Error('refused')), 5), /refused/)
})
test('the waiting screen counts down once and empties its bar with it', () => {
  const at = Date.now()
  const half = passenger.waitingTimes({ createdAt: at - 60000, expiresAt: at + 60000 })
  assert.deepEqual(half, { remaining: '1:00', progress: 50, checking: false })
  const over = passenger.waitingTimes({ createdAt: at - 120000, expiresAt: at - 1000 })
  assert.deepEqual(over, { remaining: '0:00', progress: 0, checking: true })
})
const shown = (extra) =>
  driver.present({
    session,
    phase: 'listening',
    order: null,
    offers: [
      {
        id: 'a',
        pickup: '南门',
        destination: '',
        location: { latitude: pickup.latitude, longitude: pickup.longitude },
        meters: 300,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60000,
      },
    ],
    spotlight: 'a',
    current: null,
    updatedAt: Date.now(),
    connection: '',
    locationOff: false,
    sound: true,
    firstRun: false,
    now: Date.now(),
    ...extra,
  })
test('an incoming call maps the pickup, and the driver once they are apart', () => {
  assert.equal(shown().focusMap.markers.length, 1)
  const apart = shown({ current: { latitude: 42.91, longitude: 129.51, name: '司机' } }).focusMap
  assert.equal(apart.markers.length, 2)
  assert.equal(apart.points.length, 2)
  assert.equal(shown({ spotlight: '' }).focusMap, null)
})
test('the daily count moves out of the status line only while off duty', () => {
  assert.doesNotMatch(shown({ phase: 'offline' }).meta, /今日完成/)
  assert.match(shown().meta, /今日完成 3 单/)
  assert.equal(shown({ phase: 'offline' }).today, 3)
})
