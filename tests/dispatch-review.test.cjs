const test = require('node:test')
const assert = require('node:assert/strict')
const { snapshot } = require('../backend/cloudfunctions/admin/trips/dispatch')
const { settingsInput } = require('../backend/cloudfunctions/admin/core/policy')
const { driverTheme } = require('../.test-build/services/display')
const { eligible, dispatchRadius } = require('../.test-build/shared/domain/dispatch')

const pickup = { latitude: 42.9, longitude: 129.5, name: '南门' }
const car = { latitude: 42.9015, longitude: 129.495, name: '司机' }
const now = 2000000

test('staff snapshot shows only available location data and hides expired calls and identities', () => {
  const driver = {
    status: 'active',
    online: true,
    lastSeenAt: now,
    location: { coordinates: [129.495, 42.9015] },
    plate: '吉H12345',
    phone: 'secret',
    boundOpenid: 'secret',
  }
  const order = {
    pickup,
    pickupAddress: '南门',
    status: 'pending',
    expiresAt: now + 1,
    passengerPhone: 'secret',
    passengerOpenid: 'secret',
    createdAt: now - 4000,
  }
  const data = snapshot(
    [
      driver,
      { ...driver, activeOrderId: 'secret' },
      { ...driver, lastSeenAt: now - 60001 },
      { ...driver, online: false },
      { ...driver, status: 'disabled' },
      { ...driver, location: null },
    ],
    [
      order,
      { ...order, status: 'arrived' },
      { ...order, status: 'accepted' },
      { ...order, status: 'riding' },
      { ...order, status: 'completed' },
      { ...order, expiresAt: now },
    ],
    now,
  )
  assert.deepEqual(
    data.points.map((p) => p.kind),
    // A driver on a break (presence online: false) still shows, greyed as paused.
    ['free', 'busy', 'paused', 'pending', 'arrived', 'accepted', 'riding'],
  )
  assert.equal(data.points[2].paused, true)
  assert.equal(data.points[0].latitude, car.latitude)
  assert.equal(data.points[3].longitude, pickup.longitude)
  assert.equal(data.disconnected.length, 1)
  assert.equal(data.missing, 1)
  assert.equal(data.truncated, false)
  assert.ok(!JSON.stringify(data).includes('secret'))
  const page = snapshot(Array(100).fill(driver), [], now)
  assert.equal(page.truncated, true)
  assert.equal(page.points.length, 99)
})
test('staff can narrow the radius and legacy settings cannot expand beyond 2.5 km', () => {
  const settings = { serviceCity: '延吉', orderTimeoutSeconds: 300, announcement: '', radiusMeters: 2500 }
  assert.equal(settingsInput(settings).radiusMeters, 2500)
  assert.throws(() => settingsInput({ ...settings, radiusMeters: 2501 }))
  assert.equal(dispatchRadius(1200), 1200)
  assert.equal(dispatchRadius(5000), 2500)
  assert.equal(dispatchRadius(NaN), 0)
  assert.equal(
    eligible({ place: { ...pickup, latitude: 42.924 }, online: true, enabled: true }, pickup, 5000),
    false,
  )
})
test('scheduled driver mode and manual choice respect local hours', () => {
  for (const hour of [0, 5, 6, 18, 19, 23]) {
    assert.equal(driverTheme('auto', hour), hour < 6 || hour >= 19 ? 'dark' : 'light')
    assert.equal(driverTheme('dark', hour), 'dark')
    assert.equal(driverTheme('light', hour), 'light')
  }
})
global.wx = { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }) }
test('driver pickup preview frames both points and prevents overlapping icons at the curb', () => {
  const { present } = require('../.test-build/pages/driver/view')
  const data = {
    phase: 'enRoute',
    session: { radius: 2500 },
    order: { pickup },
    offers: [],
    current: car,
    now,
  }
  const result = present(data)
  assert.equal(result.pickupMarkers.length, 2)
  assert.equal(result.pickupMarkers[0].latitude, pickup.latitude)
  assert.equal(result.pickupBounds.length, 2)
  const arrived = present({ ...data, phase: 'waiting', current: pickup })
  assert.equal(arrived.pickupMarkers.length, 1)
  assert.deepEqual(arrived.pickupBounds, [])
})
test('a pickup from the sign-in screen is used once, without local persistence', () => {
  const { stagePickup, takePickup } = require('../.test-build/services/session')
  stagePickup(pickup)
  assert.deepEqual(takePickup(), pickup)
  assert.equal(takePickup(), null)
})
test('slow speech falls back to a chime once and late callbacks stay silent', () => {
  const { config } = require('../.test-build/config')
  const { Alerts } = require('../.test-build/services/alerts')
  const original = global.setTimeout,
    oldWx = global.wx,
    oldVoice = config.voice
  const plays = []
  let timer, respond, alerts, audioError
  try {
    global.wx = {
      ...oldWx,
      getStorageSync: () => true,
      vibrateLong() {},
      setInnerAudioOption() {},
      createInnerAudioContext: () => ({
        stop() {},
        destroy() {},
        onError(callback) {
          audioError = callback
        },
        play() {
          plays.push(this.src)
        },
      }),
    }
    global.requirePlugin = () => ({
      textToSpeech: ({ success }) => {
        respond = success
      },
    })
    config.voice = true
    global.setTimeout = (fn) => {
      timer = fn
      return 0
    }
    alerts = new Alerts()
    alerts.offers([{ id: 'one', text: '上车地点' }])
    timer()
    respond({ retcode: 0, filename: 'late.wav' })
    assert.deepEqual(plays, ['/assets/call.mp3'])
    alerts.offers([{ id: 'two', text: '另一个上车地点' }])
    alerts.quiet()
    respond({ retcode: 0, filename: 'cancelled.wav' })
    assert.equal(plays.length, 1)
    alerts.offers([{ id: 'three', text: '广场' }])
    respond({ retcode: 0, filename: 'square.wav' })
    alerts.ring()
    assert.deepEqual(plays.slice(1), ['square.wav', 'square.wav'])
    audioError()
    audioError()
    assert.deepEqual(plays.slice(3), ['/assets/call.mp3'])
  } finally {
    alerts?.stop()
    config.voice = oldVoice
    global.setTimeout = original
    global.wx = oldWx
    delete global.requirePlugin
  }
})
