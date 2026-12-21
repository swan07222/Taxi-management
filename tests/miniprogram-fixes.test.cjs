// Races and failure paths in the Mini Program pages and controllers, driven with a fake wx.
const test = require('node:test')
const assert = require('node:assert/strict')
const { config } = require('../.test-build/config')
config.environment = 'test'
const api = require('../.test-build/services/api')
const { PassengerController } = require('../.test-build/pages/passenger/controller')
const { DriverController } = require('../.test-build/pages/driver/controller')
const { DutyTracker } = require('../.test-build/services/location')
const flush = () => new Promise((resolve) => setImmediate(resolve))
const noop = () => {}
const location = { latitude: 42, longitude: 129, name: '广场' }
const elsewhere = { latitude: 42.01, longitude: 129.01, name: '南门' }
const session = {
  uid: 'fixture',
  verified: true,
  radius: 2500,
  passengerOrder: '',
  driverOrder: '',
  driver: { online: true, count: 0 },
}
const ride = (id, status = 'accepted') => ({
  id,
  status,
  pickup: location,
  destination: elsewhere,
  createdAt: Date.now(),
  expiresAt: Date.now() + 300000,
  driver: { name: '师傅', phone: 'test', plate: '吉H12345', model: '捷达', location },
})
let registered, gps
global.Page = (def) => {
  registered = def
}
test.beforeEach(() => {
  gps = undefined
  global.wx = {
    getStorageSync: () => false,
    setStorageSync: noop,
    removeStorageSync: noop,
    requirePrivacyAuthorize: async () => {},
    getLocation: async () => location,
    startLocationUpdate: async () => {},
    stopLocationUpdate: noop,
    onLocationChange: (f) => {
      gps = f
    },
    offLocationChange: noop,
    onNetworkStatusChange: noop,
    offNetworkStatusChange: noop,
    setKeepScreenOn: noop,
    showToast: noop,
    vibrateLong: noop,
    reLaunch: noop,
  }
})
function open(name) {
  const file = require.resolve('../.test-build/pages/' + name + '/index')
  delete require.cache[file]
  require(file)
  return {
    ...registered,
    data: structuredClone(registered.data),
    setData(data) {
      Object.assign(this.data, data)
    },
  }
}
function passenger(t) {
  const data = {}
  const c = new PassengerController({ render: (v) => Object.assign(data, v), leave: assert.fail })
  t.after(() => c.hide())
  return { c, data }
}
// Replies the test settles by hand, in any order.
function deferred() {
  const list = []
  const next = () => {
    const d = Promise.withResolvers()
    list.push(d)
    return d.promise
  }
  return { list, next }
}

test('sharing answers synchronously and fills the trip link in through promise', async (t) => {
  const shares = deferred()
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, passengerOrder: 'a' }
    if (action === 'get') return ride('a')
    if (action === 'share') return shares.next()
    return { address: '广场' }
  })
  const page = open('passenger')
  page.onLoad()
  t.after(() => page.onUnload())
  await page.onShow()
  await flush()
  // The token was asked for as soon as the trip became shareable.
  assert.equal(shares.list.length, 1)
  const early = page.onShareAppMessage()
  assert.ok(!(early instanceof Promise))
  assert.equal(early.path, '/pages/entry/index')
  assert.equal(shares.list.length, 1)
  shares.list[0].resolve({ token: 'tok' })
  assert.equal((await early.promise).path, '/pages/share/index?token=tok')
  const late = page.onShareAppMessage()
  assert.equal(late.path, '/pages/share/index?token=tok')
  assert.equal(late.promise, undefined)
})

test('a failed share link falls back to the entry page instead of rejecting', async (t) => {
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, passengerOrder: 'a' }
    if (action === 'get') return ride('a')
    if (action === 'share') throw new api.ApiError('网络异常', 'NETWORK')
    return { address: '广场' }
  })
  const page = open('passenger')
  page.onLoad()
  t.after(() => page.onUnload())
  await page.onShow()
  await flush()
  const shared = page.onShareAppMessage()
  assert.equal((await shared.promise).path, '/pages/entry/index')
})

test('a new booking drops the old trip share link and rating form, even mid-request', async (t) => {
  let id = 'a'
  const shares = deferred()
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return { ...session, passengerOrder: id }
    if (action === 'get') return ride(input.id)
    if (action === 'share') return shares.next()
    return { address: '广场' }
  })
  const { c, data } = passenger(t)
  await c.show()
  Object.assign(data, { stars: 2, picked: ['准时到达'], comment: '好' })
  id = 'b'
  await c.show()
  assert.deepEqual([data.stars, data.picked, data.comment], [5, [], ''])
  // Trip a's link arrives after trip b was restored: it must not be offered for b.
  shares.list[0].resolve({ token: 'old' })
  await flush()
  assert.equal(c.shareToken, '')
  assert.equal(shares.list.length, 2)
  shares.list[1].resolve({ token: 'new' })
  await flush()
  assert.equal(c.shareToken, 'new')
  assert.equal(await c.share(), 'new')
  assert.equal(shares.list.length, 2)
})

test('recommended spots are kept only for the pickup they were asked for and retried after a failure', async (t) => {
  const spots = deferred()
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return session
    if (action === 'availability') return { available: 1 }
    if (action === 'spots') return spots.next()
    return { address: '广场' }
  })
  const { c } = passenger(t)
  await c.show()
  assert.equal(c.pickup.name, '广场')
  const first = c.refresh()
  await flush()
  c.pickup = elsewhere
  spots.list[0].resolve([{ name: '旧点', latitude: 42, longitude: 129 }])
  await first
  assert.deepEqual(c.spots, [])
  const second = c.refresh()
  await flush()
  spots.list[1].reject(new api.ApiError('网络异常', 'NETWORK'))
  await second
  const third = c.refresh()
  await flush()
  assert.equal(spots.list.length, 3)
  spots.list[2].resolve([{ name: '新点', latitude: 42.01, longitude: 129.01 }])
  await third
  assert.deepEqual(
    c.spots.map((s) => s.name),
    ['新点'],
  )
  await c.refresh()
  assert.equal(spots.list.length, 3)
})

test('a superseded tracker start never stops the location stream a newer start asked for', async (t) => {
  const starts = deferred()
  let stops = 0
  wx.startLocationUpdate = () => starts.next()
  wx.stopLocationUpdate = () => stops++
  t.mock.method(global, 'setInterval', () => 1234)
  t.mock.method(api, 'request', async () => ({}))
  const tracker = new DutyTracker()
  t.after(() => tracker.stop())
  const older = tracker.start(assert.fail, noop)
  const newer = tracker.start(assert.fail, noop)
  starts.list[0].resolve()
  await older
  assert.equal(stops, 0)
  starts.list[1].resolve()
  await newer
  assert.equal(stops, 0)
  assert.equal(typeof gps, 'function')
  // A start nobody superseded but stop() still releases the stream when it lands.
  tracker.stop()
  assert.equal(stops, 1)
  const late = tracker.start(assert.fail, noop)
  tracker.stop()
  starts.list[2].resolve()
  await late
  assert.equal(stops, 2)
})

test('a route reply for an older plan or another trip is dropped', async (t) => {
  const routes = deferred()
  t.mock.method(api, 'request', async (action) => {
    assert.equal(action, 'route')
    return routes.next()
  })
  const c = new DriverController({ render: noop, leave: assert.fail })
  c.current = location
  c.order = ride('a', 'riding')
  const old = c.reroute(true)
  const fresh = c.reroute(true)
  routes.list[1].resolve({ points: [elsewhere], meters: 100 })
  await fresh
  routes.list[0].resolve({ points: [location], meters: 900 })
  await old
  assert.deepEqual(c.route, [elsewhere])
  const ended = c.reroute(true)
  c.order = ride('b', 'accepted')
  routes.list[2].resolve({ points: [location], meters: 900 })
  await ended
  assert.deepEqual(c.route, [elsewhere])
})

test('the driver emergency button alerts staff with the trip and position like the passenger one', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action, input) => {
    sent.push([action, input])
    return {}
  })
  const c = new DriverController({ render: noop, leave: assert.fail })
  c.order = ride('a', 'riding')
  await c.sos()
  assert.deepEqual(sent, [['sos', { id: 'a', location: { ...location, name: '当前位置' } }]])
})

test('the shared trip keeps polling through network errors and stops only when the link is dead', async (t) => {
  const timers = []
  t.mock.method(global, 'setTimeout', (fn, ms) => timers.push({ fn, ms }))
  t.mock.method(global, 'clearTimeout', noop)
  let reply = { status: 'riding', pickup: '广场', location, updatedAt: Date.now() }
  const pending = deferred()
  let calls = 0
  t.mock.method(api, 'request', async (action) => {
    assert.equal(action, 'shared')
    calls++
    if (reply === 'hold') return pending.next()
    if (reply instanceof Error) throw reply
    return reply
  })
  const page = open('share')
  page.onLoad({ token: 'tok' })
  await page.onShow()
  assert.equal(page.data.ready, true)
  assert.equal(timers.at(-1).ms, 15000)
  reply = new api.ApiError('网络异常', 'NETWORK')
  await page.load()
  assert.equal(page.data.ready, true)
  assert.match(page.data.stale, /网络/)
  assert.equal(timers.at(-1).ms, 15000)
  await page.load()
  assert.equal(timers.at(-1).ms, 30000)
  // Overlapping loads share one request.
  reply = 'hold'
  const one = page.load()
  const two = page.load()
  pending.list[0].resolve({ status: 'riding', pickup: '广场', location, updatedAt: Date.now() })
  await Promise.all([one, two])
  assert.equal(pending.list.length, 1)
  assert.equal(page.data.stale, '')
  const scheduled = timers.length
  reply = new api.ApiError('分享已失效', 'STATE_CHANGED')
  await page.load()
  assert.equal(page.data.ready, false)
  assert.equal(page.data.error, '分享已失效')
  assert.equal(timers.length, scheduled)
  assert.equal(calls, 5)
  page.onUnload()
})

test('help shows a failed complaint list as an error and ignores a second appeal tap', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action) => {
    sent.push(action)
    if (action === 'help') return { faq: [{ q: '问', a: '答' }], hotline: '' }
    if (action === 'tickets') throw new api.ApiError('网络异常', 'NETWORK')
    return {}
  })
  const page = open('help')
  await page.load()
  assert.equal(page.data.ready, true)
  assert.equal(page.data.faq.length, 1)
  assert.equal(page.data.ticketsError, '网络异常')
  page.setData({ appealing: 't', appeal: '处理结果与事实不符', busy: true })
  await page.sendAppeal()
  assert.equal(sent.includes('appeal'), false)
})

test('driver ratings load more once at a time, keep ties across pages and survive an error', async (t) => {
  const rows = (from, count, at, rank = 0) =>
    Array.from({ length: count }, (_, i) => ({
      id: at + '-' + (rank + i),
      stars: 5,
      tags: [],
      comment: String(from + i),
      createdAt: at,
    }))
  // The first page ends with two ratings at the same millisecond as the next page's first one.
  const first = [...rows(0, 18, 500), ...rows(18, 2, 100)]
  const more = deferred()
  const asked = []
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'driverStats') return { onlineMinutes: 0 }
    if (input.before === undefined) return first
    asked.push(input.before)
    return more.next()
  })
  const page = open('center')
  await page.load()
  assert.equal(page.data.more, true)
  const a = page.more()
  const b = page.more()
  await flush()
  assert.deepEqual(asked, [{ createdAt: 100, id: '100-1' }])
  more.list[0].reject(new api.ApiError('网络异常', 'NETWORK'))
  await Promise.all([a, b])
  assert.equal(page.data.more, true)
  assert.equal(page.data.loadingMore, false)
  const c = page.more()
  await flush()
  // The server continues from the cursor: the third rating at that millisecond.
  more.list[1].resolve(rows(20, 1, 100, 2))
  await c
  assert.deepEqual(
    page.data.ratings.map((r) => r.comment),
    Array.from({ length: 21 }, (_, i) => String(i)),
  )
  assert.equal(new Set(page.data.ratings.map((r) => r.id)).size, 21)
  assert.equal(page.data.more, false)
})

test('a remembered trip reopens only to rate it shortly after drop-off', () => {
  const { resumable } = require('../.test-build/pages/passenger/controller')
  const at = Date.now()
  const done = { ...ride('a', 'completed'), completedAt: at - 600000 }
  assert.equal(resumable(done, at), true)
  assert.equal(resumable({ ...done, rated: true }, at), false)
  assert.equal(resumable({ ...done, completedAt: at - 3 * 3600000 }, at), false)
  assert.equal(resumable(ride('b', 'cancelled'), at), false)
})

test('the cancel prompt shows the free window, then warns once it has passed', () => {
  const { cancelNotice } = require('../.test-build/pages/passenger/view')
  const at = Date.now()
  assert.match(cancelNotice({ ...ride('a'), freeCancelUntil: at + 83000 }, at), /免费取消剩余 1:23/)
  assert.match(cancelNotice({ ...ride('a'), freeCancelUntil: at - 1 }, at), /可能计入你的取消记录/)
})

test('arriving sends the freshest driver position with the request', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action, input) => {
    sent.push([action, input])
    return action === 'arrive' ? { id: 'a', status: 'arrived' } : {}
  })
  const c = new DriverController({ render: noop, leave: assert.fail })
  c.order = ride('a', 'accepted')
  c.current = elsewhere
  await c.advance('arrive')
  assert.deepEqual(sent[0], ['arrive', { id: 'a', location: elsewhere }])
})
