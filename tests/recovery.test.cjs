const test = require('node:test')
const assert = require('node:assert/strict')
const { config } = require('../.test-build/config')
config.environment = 'test'
const api = require('../.test-build/services/api')
const { PassengerController } = require('../.test-build/pages/passenger/controller')
const { DriverController } = require('../.test-build/pages/driver/controller')
const { DutyTracker } = require('../.test-build/services/location')
const { Poller } = require('../.test-build/services/task')
const { current } = require('../.test-build/services/session')
const flush = () => new Promise((resolve) => setImmediate(resolve))
const location = { latitude: 42, longitude: 129, name: '广场' }
const session = {
  uid: 'fixture',
  verified: true,
  radius: 2500,
  passengerOrder: '',
  driverOrder: '',
  driver: { online: true, count: 0 },
}
const noop = () => {}
let network, gps
test.beforeEach(() => {
  network = gps = undefined
  global.wx = {
    getStorageSync: () => false,
    setStorageSync: noop,
    requirePrivacyAuthorize: async () => {},
    getLocation: async () => location,
    startLocationUpdate: async () => {},
    stopLocationUpdate: noop,
    onLocationChange: (f) => {
      gps = f
    },
    offLocationChange: (f) => {
      if (gps === f) gps = undefined
    },
    onNetworkStatusChange: (f) => {
      network = f
    },
    offNetworkStatusChange: (f) => {
      if (network === f) network = undefined
    },
    setKeepScreenOn: noop,
    showToast: noop,
    vibrateLong: noop,
  }
})
function page(t, Controller) {
  const data = {}
  const c = new Controller({ render: (v) => Object.assign(data, v), leave: assert.fail })
  t.after(() => c.hide())
  return { c, data }
}
for (const Controller of [PassengerController, DriverController]) {
  test(Controller.name + ' restores a failed login and detaches on hide', async (t) => {
    let attempts = 0
    t.mock.method(api, 'request', async (action) => {
      if (action === 'login') {
        if (++attempts === 1) throw new api.ApiError('网络异常', 'NETWORK')
        return session
      }
      return { address: '广场' }
    })
    const { c, data } = page(t, Controller)
    await c.show()
    assert.equal(data.ready, false)
    const stale = network
    network({ isConnected: true })
    await flush()
    assert.equal(data.ready, true)
    assert.equal(data.error, '')
    const restored = network
    c.hide()
    assert.equal(network, undefined)
    assert.equal(gps, undefined)
    for (const callback of [stale, restored]) {
      callback({ isConnected: false })
      callback({ isConnected: true })
    }
    await flush()
    assert.equal(attempts, 2)
  })
}
test('a late login cannot replace a restored session or restart the page', async (t) => {
  let resolveOld
  const first = new Promise((resolve) => {
    resolveOld = resolve
  })
  let calls = 0
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return ++calls === 1 ? first : session
    return {}
  })
  const { c, data } = page(t, DriverController)
  const opening = c.show()
  await flush()
  network({ isConnected: false })
  network({ isConnected: true })
  await flush()
  resolveOld({ ...session, driver: null })
  await opening
  assert.equal(current(), session)
  assert.equal(data.phase, 'listening')
})
test('disconnect drops stale offers and reconnect recovers the assigned pickup without another grab', async (t) => {
  let release,
    assigned = false,
    rings = 0,
    closed = 0
  wx.vibrateLong = () => rings++
  const calls = []
  t.mock.method(api, 'watchOrder', () => () => closed++)
  t.mock.method(api, 'request', async (action) => {
    calls.push(action)
    if (action === 'login') return { ...session, driverOrder: assigned ? 'o' : '' }
    if (action === 'nearby')
      return new Promise((resolve) => {
        release = resolve
      })
    if (action === 'get') return { id: 'o', status: 'accepted', pickup: location, phone: 'test' }
    return {}
  })
  const { c, data } = page(t, DriverController)
  await c.show()
  const pending = c.refresh()
  const oldGPS = gps
  network({ isConnected: false })
  assert.equal(gps, undefined)
  release([{ id: 'stale', pickup: '广场', expiresAt: Date.now() + 60000 }])
  await pending
  assert.equal(rings, 0)
  assert.deepEqual(data.offers, [])
  assert.match(data.connection, /断开/)
  assigned = true
  network({ isConnected: true })
  await flush()
  oldGPS({ ...location, latitude: 5 })
  assert.equal(c.tracker.get().latitude, location.latitude)
  assert.equal(data.phase, 'enRoute')
  assert.equal(data.connection, '')
  assert.equal(calls.includes('accept'), false)
  c.leave()
  assert.equal(closed, 1)
})
test('a delayed create reply after reconnect restores the booking without submitting twice', async (t) => {
  let finish,
    creates = 0
  const ride = { id: 'ride', status: 'pending', pickup: location, expiresAt: Date.now() + 60000 }
  wx.requestSubscribeMessage = ({ fail }) => fail()
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, passengerOrder: creates ? ride.id : '' }
    if (action === 'create') {
      creates++
      return new Promise((resolve) => {
        finish = resolve
      })
    }
    if (action === 'get') return { ...ride, status: 'accepted' }
    return { address: '广场' }
  })
  const { c, data } = page(t, PassengerController)
  await c.show()
  const booking = c.call()
  await flush()
  network({ isConnected: false })
  network({ isConnected: true })
  await flush()
  finish(ride)
  await booking
  assert.equal(creates, 1)
  assert.equal(data.phase, 'matched')
})
test('expired offers keep the original feed ticket and never ring', async (t) => {
  const rows = [{ id: 'old', expiresAt: Date.now() - 1000, pickup: '广场', meters: 5 }]
  let subscribed,
    rings = 0
  wx.vibrateLong = () => rings++
  t.mock.method(api, 'watchOffers', (result) => {
    subscribed = result
    return noop
  })
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return session
    if (action === 'nearby') return rows
    return {}
  })
  const { c, data } = page(t, DriverController)
  await c.show()
  await c.refresh()
  assert.equal(subscribed, rows)
  assert.deepEqual(data.offers, [])
  assert.equal(rings, 0)
})
test('a silent GPS stream uses fewer fixes while maintaining fresh stationary reports', async (t) => {
  let fixes = 0,
    reports = 0,
    time = 100000,
    tick
  t.mock.method(Date, 'now', () => time)
  t.mock.method(global, 'setInterval', (callback) => {
    tick = callback
    return 1234
  })
  wx.getLocation = async () => {
    fixes++
    return location
  }
  t.mock.method(api, 'request', async (action) => {
    assert.equal(action, 'report')
    reports++
  })
  const tracker = new DutyTracker()
  t.after(() => tracker.stop())
  await tracker.start(assert.fail, noop)
  for (let i = 0; i < 8; i++) {
    time += 5000
    tick()
    await flush()
  }
  assert.equal(reports, 2)
  assert.equal(fixes, 4)
  tracker.stop()
  tick()
  await flush()
  assert.equal(fixes, 4)
})
test('mid-booking reporting survives a hidden page and network errors, then ends with the order', async (t) => {
  let time = 100000,
    tick,
    reports = 0,
    reply = {}
  t.mock.method(Date, 'now', () => time)
  t.mock.method(global, 'setInterval', (callback) => {
    tick = callback
    return 4321
  })
  wx.getLocation = async () => location
  t.mock.method(api, 'request', async (action) => {
    assert.equal(action, 'report')
    reports++
    if (reply instanceof Error) throw reply
    return reply
  })
  const tracker = new DutyTracker()
  t.after(() => tracker.stop())
  await tracker.start(assert.fail, noop)
  tracker.keepForOrder()
  const step = async () => {
    time += 40000
    tick()
    await flush()
  }
  reply = Error('网络错误')
  await step()
  assert.equal(reports, 2)
  reply = { activeOrder: true }
  await step()
  assert.equal(reports, 3)
  reply = { activeOrder: false }
  await step()
  assert.equal(reports, 4)
  await step()
  assert.equal(reports, 4)
})
test('an old pending refresh cannot stall or unlock the new foreground poller', async (t) => {
  let tick
  const pending = []
  t.mock.method(global, 'setInterval', (callback) => {
    tick = callback
    return 1234
  })
  const poller = new Poller(() => new Promise((resolve) => pending.push(resolve)))
  t.after(() => poller.stop())
  poller.start()
  tick()
  poller.start()
  tick()
  assert.equal(pending.length, 2)
  pending[0](30000)
  await flush()
  tick()
  assert.equal(pending.length, 2)
  pending[1](30000)
})

test('a failed driver report invalidates the in-flight nearby result until presence recovers', async (t) => {
  let failed,
    reported,
    release,
    rings = 0
  const rows = [{ id: 'call', pickup: '广场', meters: 10, expiresAt: Date.now() + 60000 }]
  wx.vibrateLong = () => rings++
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return session
    if (action === 'nearby')
      return release
        ? rows
        : new Promise((resolve) => {
            release = resolve
          })
    assert.fail(action)
  })
  const { c, data } = page(t, DriverController)
  c.tracker.start = async (f, r) => {
    failed = f
    reported = r
    reported(location)
  }
  await c.show()
  const pending = c.refresh()
  failed(new api.ApiError('网络异常', 'NETWORK'))
  release(rows)
  await pending
  await c.refresh()
  assert.equal(rings, 0)
  assert.equal(data.focus, null)
  assert.match(data.connection, /网络异常/)
  reported(location)
  await c.refresh()
  assert.equal(rings, 1)
  assert.equal(data.focus.id, 'call')
  assert.match(data.note, /定时刷新/)
})

test('stale history cannot trap the passenger or erase an active server booking', async (t) => {
  let active = false,
    removed = 0
  wx.getStorageSync = (key) => (key === 'last-order-fixture' ? 'stale' : false)
  wx.removeStorageSync = (key) => {
    assert.equal(key, 'last-order-fixture')
    removed++
  }
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return { ...session, passengerOrder: active ? 'current' : '' }
    if (action === 'reverse') return { address: '广场' }
    assert.equal(action, 'get')
    assert.equal(input.id, active ? 'current' : 'stale')
    throw new api.ApiError('订单已变更', 'STATE_CHANGED')
  })
  const { c, data } = page(t, PassengerController)
  await c.show()
  assert.equal(removed, 1)
  assert.equal(data.ready, true)
  assert.equal(c.phase, 'idle')
  active = true
  await c.show()
  assert.equal(removed, 1)
  assert.equal(data.ready, false)
  assert.match(data.error, /订单已变更/)
})
test('disconnected passengers immediately stop seeing an old availability count', async (t) => {
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return session
    if (action === 'availability') return { available: 3 }
    return { address: '广场' }
  })
  const { c, data } = page(t, PassengerController)
  await c.show()
  await c.refresh()
  assert.equal(data.available, 3)
  network({ isConnected: false })
  assert.equal(data.nearby, '')
  assert.equal(data.available, null)
})

test('a dismissed duty page never starts a foreground tracker after late background denial', async (t) => {
  const pending = Promise.withResolvers()
  const previous = config.background
  config.background = true
  const tracker = new DutyTracker()
  t.after(() => {
    tracker.stop()
    config.background = previous
  })
  wx.startLocationUpdateBackground = () => pending.promise
  const foreground = t.mock.method(wx, 'startLocationUpdate')
  const start = tracker.start(assert.fail, assert.fail)
  tracker.stop()
  pending.reject(Error('denied'))
  await start
  assert.equal(foreground.mock.callCount(), 0)
  assert.equal(gps, undefined)
})
