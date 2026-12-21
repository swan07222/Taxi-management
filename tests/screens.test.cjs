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
  assert.deepEqual(half, { remaining: '1:00', checking: false })
  const over = passenger.waitingTimes({ createdAt: at - 120000, expiresAt: at - 1000 })
  assert.deepEqual(over, { remaining: '0:00', checking: true })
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
test('the assignment expires independently of the order and the bar uses its own response window', () => {
  const offer = {
    id: 'a',
    createdAt: 10000,
    expiresAt: 310000,
    assignedUntil: 30000,
    answerSeconds: 20,
    meters: 100,
  }
  const show = (now) => shown({ now, offers: [offer] })
  assert.equal(show(25000).focus.remaining, '0:05')
  assert.equal(show(25000).focus.progress, 25)
  assert.equal(show(30000).focus, null)
  assert.deepEqual(show(30000).offers, [])
  assert.equal(
    shown({ now: 25000, offers: [{ ...offer, assignedUntil: undefined }] }).focus.remaining,
    '4:45',
  )
  assert.equal(shown({ now: 25000, offers: [{ ...offer, expiresAt: 24000 }] }).focus, null)
})
test('receipt shows final fare and itemized charges in yuan', () => {
  assert.deepEqual(
    driver.receipt({
      meters: 3100,
      seconds: 600,
      fare: { total: 1225, lines: [{ label: '停车费', amount: 225 }] },
    }),
    { distance: '3.1 公里', minutes: '10 分钟', fare: '12.25', lines: [{ label: '停车费', amount: '2.25' }] },
  )
})
test('an incoming call maps the pickup, and the driver once they are apart', () => {
  assert.equal(shown().focusMap.markers.length, 1)
  const apart = shown({ current: { latitude: 42.91, longitude: 129.51, name: '司机' } }).focusMap
  assert.equal(apart.markers.length, 2)
  assert.equal(apart.points.length, 2)
  assert.equal(shown({ spotlight: '' }).focusMap, null)
})
test('the driver dashboard shows units and distinguishes unavailable totals from zero', () => {
  const partial = shown()
  assert.equal(partial.radius, '2.5 公里')
  assert.equal(partial.todayFare, '—')
  assert.equal(partial.todayKm, '—')
  const totals = shown({ session: { ...session, driver: { dailyFare: 12650, dailyMeters: 42825 } } })
  assert.equal(totals.todayFare, '126.50')
  assert.equal(totals.todayKm, '42.8')
  const zero = shown({ session: { ...session, driver: { dailyFare: 0, dailyMeters: 0 } } })
  assert.equal(zero.todayFare, '0.00')
  assert.equal(zero.todayKm, '0.0')
})

test('the daily count moves out of the status line only while off duty', () => {
  assert.doesNotMatch(shown({ phase: 'offline' }).meta, /今日完成/)
  assert.match(shown().meta, /今日完成 3 单/)
  assert.equal(shown({ phase: 'offline' }).today, 3)
})
