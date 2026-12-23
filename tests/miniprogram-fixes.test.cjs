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

test('sharing advertises a trip only after its token arrives', async (t) => {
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
  assert.equal(early.title, '金达莱出行')
  assert.equal(page.data.shareState, 'preparing')
  await flush()
  assert.equal(page.data.shareState, 'ready')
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
  assert.equal(shared.path, '/pages/entry/index')
  assert.equal(shared.title, '金达莱出行')
  assert.equal(page.data.shareState, 'failed')
})

test('empty token can be retried and a finished trip never shares its cached token', async (t) => {
  let attempt = 0
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, passengerOrder: 'a' }
    if (action === 'get') return ride('a')
    if (action === 'share') return { token: attempt++ ? 'valid' : '   ' }
    return {}
  })
  const { c, data } = passenger(t)
  await c.show()
  await flush()
  assert.equal(data.shareState, 'failed')
  assert.equal(await c.share(), 'valid')
  assert.equal(data.shareState, 'ready')
  c.order.status = 'completed'
  assert.equal(c.currentShareToken, '')
  assert.equal(await c.share(), '')
})

test('malformed share replies allow a retry without issuing duplicate requests', async (t) => {
  const shares = deferred()
  t.mock.method(api, 'request', async (action) => {
    assert.equal(action, 'share')
    return shares.next()
  })
  const { c, data } = passenger(t)
  c.order = ride('a')
  const first = c.share()
  assert.equal(c.share(), first)
  shares.list[0].resolve({ token: 7 })
  assert.equal(await first, '')
  assert.equal(data.shareState, 'failed')
  const retry = c.share()
  shares.list[1].resolve({ token: ' valid ' })
  assert.equal(await retry, 'valid')
  assert.equal(c.currentShareToken, 'valid')
  assert.equal(shares.list.length, 2)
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
  assert.deepEqual([data.stars, data.picked, data.comment], [0, [], ''])
  // Trip a's link arrives after trip b was restored: it must not be offered for b.
  shares.list[0].resolve({ token: 'old' })
  await flush()
  assert.equal(c.shareToken, '')
  assert.equal(data.shareState, 'preparing')
  assert.equal(shares.list.length, 2)
  shares.list[1].resolve({ token: 'new' })
  await flush()
  assert.equal(c.shareToken, 'new')
  assert.equal(await c.share(), 'new')
  assert.equal(shares.list.length, 2)
})

test('changing the pickup drops its notice immediately, even if availability fails or arrives late', async (t) => {
  const login = { ...session, announcement: 'global' }
  const replies = deferred()
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return login
    if (action === 'availability') return replies.next()
    if (action === 'spots') return [elsewhere]
    return { address: '广场' }
  })
  const { c, data } = passenger(t)
  await c.show()
  const first = c.refresh()
  replies.list[0].resolve({ available: 1, announcement: 'area A' })
  await first
  assert.equal(data.announcement, 'area A')
  assert.equal(login.announcement, 'global')
  const late = c.refresh()
  c.pickSpot(0)
  assert.equal(data.announcement, 'global')
  replies.list[1].resolve({ available: 1, announcement: 'stale' })
  await late
  const failed = c.refresh()
  replies.list[2].reject(new Error('offline'))
  await failed
  assert.equal(data.announcement, 'global')
  const second = c.refresh()
  replies.list[3].resolve({ available: 2, announcement: 'area B' })
  await second
  assert.equal(data.announcement, 'area B')
  await c.moved(location)
  assert.equal(data.announcement, 'global')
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

test('zoom keeps a manually chosen pickup and only a drag looks up a new centre', async (t) => {
  const focused = []
  const lookups = []
  const centers = []
  const writes = []
  wx.chooseLocation = async () => elsewhere
  wx.createMapContext = () => ({
    moveToLocation: (point) => focused.push(point),
    getCenterLocation: (callbacks) => centers.push(callbacks),
  })
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return session
    if (action === 'reverse') {
      lookups.push(input.location)
      return { address: location.name }
    }
    if (action === 'create') writes.push(input)
    return {}
  })
  const page = open('passenger')
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  await flush()
  page.searchPickup()
  await flush()
  assert.equal(page.data.pickup, elsewhere.name)
  const begin = () => page.region({ type: 'begin', causedBy: 'gesture' })
  begin()
  page.callTaxi()
  page.region({ type: 'regionchange', detail: { type: 'end', causedBy: 'scale' } })
  page.region({ type: 'end', causedBy: 'update' })
  await flush()
  assert.deepEqual(writes, [])
  assert.deepEqual(focused, [{ latitude: elsewhere.latitude, longitude: elsewhere.longitude }])
  assert.equal(centers.length, 0)
  assert.equal(lookups.length, 1)
  assert.equal(page.data.pickup, elsewhere.name)
  assert.equal(page.data.resolving, false)
  begin()
  const drag = page.region({ type: 'end', causedBy: 'drag' })
  begin()
  page.region({ type: 'end', causedBy: 'scale' })
  assert.equal(page.data.resolving, true)
  centers[0].success(location)
  await drag
  assert.equal(page.data.pickup, location.name)
  assert.equal(lookups.length, 2)
  assert.equal(page.data.resolving, false)
})

test('only confirmed GPS permission denial offers settings, never an address lookup failure', async (t) => {
  const { c, data } = passenger(t)
  c.session = session
  let checks = 0
  let permission = false
  wx.getSetting = async () => {
    checks++
    return { authSetting: { 'scope.userLocation': permission } }
  }
  t.mock.method(api, 'request', async () => ({ address: '' }))
  await c.locate()
  assert.equal(data.unnamed, true)
  assert.equal(data.locationDenied, false)
  assert.equal(checks, 0)
  wx.getLocation = async () => {
    throw Error('no fix')
  }
  for (permission of [false, true, undefined]) {
    await c.locate()
    assert.equal(data.unnamed, false)
    assert.equal(data.locationOff, true)
    assert.equal(data.locationDenied, permission === false)
  }
  wx.getSetting = async () => {
    throw Error('settings unavailable')
  }
  await c.locate()
  assert.equal(data.locationDenied, false)
  const template = require('node:fs').readFileSync('frontend/miniprogram/pages/passenger/index.wxml', 'utf8')
  assert.match(template, /<button wx:(?:el)?if="{{locationDenied}}"[^>]*bindtap="settings"/)
  assert.match(template, /<button wx:elif="{{locationOff}}"[^>]*bindtap="locate"/)
})

test('a delayed permission result cannot replace a manual pickup', async (t) => {
  const { c, data } = passenger(t)
  c.session = session
  const settings = deferred()
  wx.getSetting = settings.next
  wx.getLocation = async () => {
    throw Error('no fix')
  }
  wx.chooseLocation = async () => elsewhere
  const pending = c.locate()
  await flush()
  await c.search('pickup')
  settings.list[0].resolve({ authSetting: { 'scope.userLocation': false } })
  await pending
  assert.equal(data.pickup, elsewhere.name)
  assert.equal(data.locationDenied, false)
  assert.equal(data.locationOff, false)
})

test('dragging immediately blocks booking, ignores stale centres and recovers from map failure', async (t) => {
  const centers = []
  const names = deferred()
  const writes = []
  wx.createMapContext = () => ({ getCenterLocation: (callbacks) => centers.push(callbacks) })
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return session
    if (action === 'reverse') return input.location.latitude === 42 ? { address: '广场' } : names.next()
    if (action === 'create') writes.push(input)
    if (action === 'spots') return []
    return { available: 1 }
  })
  const page = open('passenger')
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  await flush()
  assert.equal(page.data.pickup, '广场')
  const begin = () => page.region({ type: 'begin', causedBy: 'gesture' })
  const end = () => page.region({ type: 'regionchange', detail: { type: 'end', causedBy: 'drag' } })
  page.region({ type: 'begin', causedBy: 'update' })
  assert.equal(page.data.resolving, false)
  page.toggleSheet()
  begin()
  assert.equal(page.data.sheetOpen, false)
  assert.equal(page.data.pickup, '正在定位上车点…')
  assert.equal(page.data.resolving, true)
  page.callTaxi()
  const late = end()
  page.callTaxi()
  begin()
  const pending = end()
  centers[1].success(elsewhere)
  await flush()
  page.callTaxi()
  assert.equal(page.data.resolving, true)
  begin()
  const latest = end()
  centers[2].success(location)
  await latest
  centers[0].success(elsewhere)
  names.list[0].resolve({ address: '过时的上车点' })
  await Promise.all([late, pending])
  assert.equal(names.list.length, 1)
  assert.equal(page.data.pickup, '广场')
  assert.equal(page.data.resolving, false)
  begin()
  const failed = end()
  centers[3].fail(new Error('map unavailable'))
  await failed
  assert.equal(page.data.unnamed, true)
  assert.equal(page.data.pickup, '')
  assert.equal(page.data.resolving, false)
  page.callTaxi()
  await flush()
  assert.deepEqual(writes, [])
})

test('a recommended stop wins over an old geocode and clears a duplicate destination', async (t) => {
  const { c, data } = passenger(t)
  c.session = session
  c.spots = [elsewhere]
  c.destination = elsewhere
  const reverse = deferred()
  t.mock.method(api, 'request', () => reverse.next())
  const old = c.moved(location)
  await flush()
  c.pickSpot(0)
  reverse.list[0].resolve({ address: '旧地址' })
  await old
  assert.equal(data.pickup, elsewhere.name)
  assert.equal(data.destination, '')
  assert.equal(data.resolving, false)
})

for (const status of ['pending', 'accepted', 'arrived']) {
  test('passenger cancellation in ' + status + ' offers only applicable reasons', async (t) => {
    const reasons = []
    const sent = []
    t.mock.method(api, 'watchOrder', () => noop)
    t.mock.method(api, 'request', async (action, input) => {
      if (action === 'login') return { ...session, passengerOrder: 'a' }
      if (action === 'get') return ride('a', status)
      if (action === 'cancel') sent.push(input)
      return {}
    })
    wx.showModal = async (options) => {
      assert.equal(options.confirmColor, '#b62e31')
      assert.equal(options.cancelText, '继续等待')
      return { confirm: true }
    }
    wx.showActionSheet = async ({ itemList }) => {
      reasons.push(...itemList)
      return { tapIndex: itemList.indexOf('叫错地点') }
    }
    const page = open('passenger')
    page.onLoad()
    t.after(() => page.onUnload())
    page.onShow()
    await flush()
    if (status === 'pending') assert.equal(page.data.searchRadius, '2.5 公里')
    await page.cancel()
    assert.equal(reasons.includes('司机迟迟未到'), status === 'accepted')
    assert.deepEqual(sent, [{ id: 'a', reason: '叫错地点' }])
  })
}

test('a search with no configured radius makes no distance claim', () => {
  const { present } = require('../.test-build/pages/passenger/view')
  const view = present({ session: { ...session, radius: 0 }, phase: 'calling', order: ride('a', 'pending') })
  assert.equal(view.searchRadius, '')
})

test('the passenger map always offers SOS and requires a choice before alerting or dialling', async (t) => {
  const template = require('node:fs').readFileSync('frontend/miniprogram/pages/passenger/index.wxml', 'utf8')
  // The full-screen search replaces the tray. Both branches must offer SOS.
  const search = template.indexOf('<block wx:if="{{phase===\'calling\'}}">')
  const tray = template.indexOf('<view wx:else class="tray ')
  assert.ok(search >= 0 && tray > search)
  for (const branch of [template.slice(search, tray), template.slice(tray)]) {
    const buttons = branch.match(
      /<button\b[^>]*bindtap="sos"[^>]*>(?:<app-icon [^>]*\/>)?紧急求助<\/button>/g,
    )
    assert.equal(buttons?.length, 1)
    assert.match(buttons[0], /aria-label="紧急求助"/)
    assert.doesNotMatch(buttons[0], /wx:if|wx:elif|hidden|disabled/)
  }

  const sent = []
  const dialled = []
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'reverse') return { address: '测试广场' }
    sent.push([action, input])
    return { received: true }
  })
  wx.makePhoneCall = ({ phoneNumber }) => dialled.push(phoneNumber)
  const page = open('passenger')
  page.onLoad()
  t.after(() => page.onUnload())
  page.sos()
  assert.equal(page.data.sosOpen, true)
  assert.deepEqual(sent, [])
  assert.deepEqual(dialled, [])
  const decide = (choice) => page.decideSos({ detail: { choice } })
  await decide('cancel')
  assert.equal(page.data.sosOpen, false)
  await decide('call')
  assert.deepEqual(sent, [])
  assert.deepEqual(dialled, [])

  page.sos()
  await decide('notify')
  await flush()
  assert.equal(sent.length, 2)
  assert.equal(sent[0][1].id, undefined)
  assert.equal(sent[0][1].incidentId, sent[1][1].incidentId)
  assert.deepEqual(sent[1][1].location, { ...location, name: '当前位置' })
  assert.deepEqual(dialled, [])
  page.sos()
  await Promise.all([decide('call'), decide('call')])
  assert.deepEqual(dialled, ['110'])
  await flush()
  assert.equal(sent.length, 4)
  assert.notEqual(sent[0][1].incidentId, sent[2][1].incidentId)
  assert.equal(sent[2][1].incidentId, sent[3][1].incidentId)
})

test('both roles send before GPS resolves and a late fix keeps the original trip and confirmation', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action, input) => {
    assert.equal(action, 'sos')
    sent.push(input)
    return { received: true }
  })
  const fixes = deferred()
  wx.getLocation = fixes.next
  for (const c of [passenger(t).c, new DriverController({ render: noop, leave: assert.fail })]) {
    c.order = ride('trip', 'riding')
    const start = sent.length
    const sending = c.sos()
    await flush()
    assert.equal(sent.length, start + 1)
    assert.ok(sent[start].incidentId)
    c.order = ride('replacement')
    fixes.list.at(-1).resolve(location)
    await sending
    await flush()
    assert.equal(sent.length, start + 2)
    assert.equal(sent.at(-1).id, 'trip')
    assert.equal(sent.at(-1).incidentId, sent[start].incidentId)
    assert.equal(sent.at(-1).freshFix, true)
    assert.equal(sent.at(-1).location.latitude, location.latitude)
  }
})

test('a lost SOS reply retries the same ID even after switching trips', async (t) => {
  const sent = []
  const { c } = passenger(t)
  c.order = ride('original')
  wx.getLocation = async () => {
    throw Error('no GPS')
  }
  t.mock.method(api, 'request', async (action, input) => {
    assert.equal(action, 'sos')
    sent.push(input)
    if (sent.length === 1) {
      c.order = ride('new')
      throw Error('reply lost')
    }
    return { received: true }
  })
  assert.equal(await c.sos(), true)
  assert.equal(sent.length, 2)
  assert.equal(sent[0].id, 'original')
  assert.ok(sent[0].incidentId)
  assert.deepEqual(sent[1], sent[0])
})

test('an SOS acknowledgement wins over a failed location update and an out-of-order reply', async (t) => {
  const { c } = passenger(t)
  const first = Promise.withResolvers()
  let updateFirst = true
  t.mock.method(api, 'request', async (_, input) => {
    if (updateFirst) return input.freshFix ? { received: true } : first.promise
    if (input.freshFix) throw Error('GPS upload failed')
    return { received: true }
  })
  assert.equal(await c.sos(), true)
  first.resolve({ received: true })
  updateFirst = false
  assert.equal(await c.sos(location), true)
  await flush()
})

test('passenger SOS links only an active trip and still sends without GPS', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action, input) => sent.push([action, input.id, input.location]))
  const { c } = passenger(t)
  c.order = ride('active', 'riding')
  await c.sos()
  await flush()
  c.order = ride('ended', 'completed')
  wx.getLocation = async () => {
    throw new Error('denied')
  }
  await c.sos()
  assert.deepEqual(sent, [
    ['sos', 'active', undefined],
    ['sos', 'active', { ...location, name: '当前位置' }],
    ['sos', undefined, undefined],
  ])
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
  await flush()
  assert.equal(sent.length, 2)
  assert.equal(sent[0][1].id, 'a')
  assert.equal(sent[0][1].incidentId, sent[1][1].incidentId)
  assert.deepEqual(sent[1][1].location, { ...location, name: '当前位置' })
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
  assert.match(cancelNotice({ ...ride('a'), freeCancelUntil: at - 1 }, at), /可能计入您的取消记录/)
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

test('an expired assignment closes decline and cannot be accepted after slow GPS', async (t) => {
  let driver
  const sent = []
  t.mock.method(DriverController.prototype, 'show', async function () {
    driver = this
  })
  t.mock.method(api, 'request', async (action) => sent.push(action))
  Object.assign(wx, { setBackgroundColor: noop, setNavigationBarColor: noop })
  const page = open('driver')
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  const now = api.now()
  driver.session = session
  driver.visible = true
  driver.updatedAt = Date.now()
  driver.offers = [
    {
      id: 'a',
      assignedUntil: now + 20000,
      createdAt: now,
      expiresAt: now + 300000,
      meters: 42,
      pickup: '测试',
    },
  ]
  driver.spotlight = 'a'
  page.decline({ detail: { id: 'a' } })
  assert.ok(page.data.declineSheet)
  const fix = Promise.withResolvers()
  wx.getLocation = () => fix.promise
  const accepting = driver.accept('a')
  driver.offers[0].assignedUntil = now - 1
  driver.tick()
  assert.equal(page.data.declineSheet, false)
  assert.equal(page.data.declining, '')
  fix.resolve(location)
  await accepting
  assert.deepEqual(sent, [])
})
test('boarding requires confirmation and a pending modal cannot board another order', async (t) => {
  Object.assign(wx, { setBackgroundColor: noop, setNavigationBarColor: noop })
  let id = 'first',
    boards = 0,
    finish
  wx.showModal = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, driverOrder: id, driver: { online: false } }
    if (action === 'get') return ride(id, 'arrived')
    if (action === 'board') boards++
    return {}
  })
  const page = open('driver')
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  await flush()
  page.board()
  finish({ confirm: false })
  await flush()
  assert.equal(boards, 0)
  page.board()
  page.onHide()
  id = 'second'
  page.onShow()
  await flush()
  finish({ confirm: true })
  await flush()
  assert.equal(boards, 0)
})
test('finishing asks once, survives a failed request and mentions no fees', async (t) => {
  Object.assign(wx, { setBackgroundColor: noop, setNavigationBarColor: noop })
  let id = 'ride1',
    attempts = 0
  const modals = []
  wx.showModal = async (modal) => {
    modals.push(modal)
    return { confirm: true }
  }
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return { ...session, driverOrder: id, driver: { online: false } }
    if (action === 'get')
      return { ...ride(id, 'riding'), trip: { meters: 1000, seconds: 120, fare: { total: 800, lines: [] } } }
    if (action === 'complete') {
      attempts++
      assert.deepEqual(input.extras, [])
      if (attempts === 1) throw new api.ApiError('模拟失败', 'NETWORK')
      id = ''
      return { status: 'completed' }
    }
    return {}
  })
  const page = open('driver')
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  await flush()
  page.openFinish()
  await Promise.all([page.finish(), page.finish()])
  assert.equal(attempts, 1)
  assert.equal(modals.length, 1)
  assert.doesNotMatch(modals[0].content, /费|¥/)
  assert.equal(page.data.finishing, true)
  await page.finish()
  assert.equal(attempts, 2)
  assert.equal(page.data.finishing, false)
})

test('accepting uses the fix the shift already has instead of waiting for a new one', async (t) => {
  const location = require('../.test-build/services/location')
  const { DriverController } = require('../.test-build/pages/driver/controller')
  const fix = { name: '', latitude: 42.9, longitude: 129.5 }
  const asked = t.mock.method(location, 'position', async () => ({ ...fix, latitude: 43 }))
  const sent = []
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'accept') sent.push(input.location.latitude)
    return { status: 'accepted' }
  })
  const c = new DriverController({ render: noop, leave: noop })
  c.tracker.recent = () => fix
  await c.accept('o1')
  assert.equal(asked.mock.callCount(), 0)
  c.tracker.recent = () => undefined
  await c.accept('o2')
  assert.deepEqual(sent, [42.9, 43])
})

test('a failing route service is not asked again on every trip refresh', async (t) => {
  const { DriverController } = require('../.test-build/pages/driver/controller')
  let routes = 0
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (action === 'route') {
      routes++
      throw new api.ApiError('模拟失败', 'NETWORK')
    }
    return { ...ride('r1', 'riding'), destination: { name: '终点', latitude: 43, longitude: 129.6 } }
  })
  const c = new DriverController({ render: noop, leave: noop })
  t.after(() => c.close())
  c.current = { name: '', latitude: 42.9, longitude: 129.5 }
  const token = c.epoch.current
  await c.refreshTrip('r1', token)
  await c.refreshTrip('r1', token)
  assert.equal(routes, 1)
  c.replannedAt -= 30000
  await c.refreshTrip('r1', token)
  assert.equal(routes, 2)
})

test('SOS accepts a late acknowledgement and retries with the newest fix', async (t) => {
  const { sendSos } = require('../.test-build/services/device')
  const gpsFix = t.mock.method(require('../.test-build/services/location'), 'sosPosition', async () => {
    throw Error('GPS')
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = Promise.withResolvers()
  const request = t.mock.method(api, 'request', () => first.promise)
  const delivered = sendSos('trip')
  await flush()
  t.mock.timers.tick(5500)
  await flush()
  first.resolve({})
  assert.equal(await delivered, true)
  gpsFix.mock.mockImplementation(async () => elsewhere)
  const sent = []
  request.mock.mockImplementation(async (action, input) => {
    sent.push(input)
    if (sent.length < 3) throw Error('offline')
    return {}
  })
  const retry = sendSos('trip', location)
  await flush()
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(await retry, true)
  assert.deepEqual(
    sent.map((s) => s.location),
    [location, elsewhere, elsewhere],
  )
  assert.equal(new Set(sent.map((s) => s.incidentId)).size, 1)
  assert.equal(sent[2].freshFix, true)
})

test('delayed acknowledgement cannot make an old GPS fix recent', async (t) => {
  const tracker = new DutyTracker()
  t.after(() => tracker.stop())
  let time = Date.now()
  t.mock.method(Date, 'now', () => time)
  t.mock.method(api, 'request', async () => {
    time += 10000
    return {}
  })
  await tracker.start(assert.fail, noop)
  assert.ok(tracker.recent())
  time += 21000
  assert.equal(tracker.recent(), undefined)
})

test('direct offers win over nearby open calls and a renewed deadline rings again', (t) => {
  const alerts = new (require('../.test-build/services/alerts').Alerts)()
  t.after(() => alerts.stop())
  const grab = { id: 'near', text: 'near' }
  const direct = { id: 'far', text: 'far', assignedUntil: Date.now() + 5000 }
  assert.equal(alerts.offers([grab, direct]), direct)
  assert.equal(alerts.offers([{ ...grab, id: 'new' }, direct]), null)
  assert.equal(alerts.offers([grab, { ...direct, assignedUntil: direct.assignedUntil + 1 }]).id, 'far')
})

test('a reassigned trip clears the driver screen and reloads ownership', async (t) => {
  const c = new DriverController({ render: noop, leave: assert.fail })
  c.session = session
  c.order = ride('a')
  c.route = [location]
  const show = t.mock.method(c, 'show', async () => {})
  t.mock.method(api, 'request', async () => {
    throw new api.ApiError('已改派', 'FORBIDDEN')
  })
  await c.refresh()
  assert.equal(c.order, null)
  assert.deepEqual(c.route, [])
  assert.equal(show.mock.callCount(), 1)
})

test('shared trip keeps polling through a hand-back and stops on completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const states = ['pending', 'accepted', 'completed']
  const mock = t.mock.method(api, 'request', async () => ({ status: states.shift() }))
  const page = open('share')
  page.onLoad({ token: 'temporary' })
  t.after(() => page.onUnload())
  page.onShow()
  await flush()
  for (const status of ['accepted', 'completed', 'completed']) {
    t.mock.timers.tick(15000)
    await flush()
    assert.equal(page.data.trip.status, status)
  }
  assert.equal(mock.mock.callCount(), 3)
})

test('late feedback does not overwrite the next booking', async (t) => {
  const { c } = passenger(t)
  const saved = Promise.withResolvers()
  t.mock.method(api, 'request', () => saved.promise)
  c.order = ride('old', 'completed')
  const work = [c.rate(4, [], ''), c.complain('绕路', '原订单')]
  c.order = ride('new')
  saved.resolve({})
  await Promise.all(work)
  assert.equal(c.order.rated, undefined)
  assert.equal(c.order.complained, undefined)
})

test('minimum version uses numeric segments and waits for an idle session', async (t) => {
  const { olderVersion, signIn } = require('../.test-build/services/session')
  assert.equal(olderVersion('1.10.0', '1.9.9'), false)
  assert.equal(olderVersion('1.9.10', '1.10.0'), true)
  wx.getAccountInfoSync = () => ({ miniProgram: { version: '1.9.10' } })
  const prompts = []
  wx.showModal = (m) => prompts.push(m)
  const state = { ...session, passengerOrder: 'a', version: { minimum: '1.10.0', notes: '新版本' } }
  t.mock.method(api, 'request', async () => state)
  await signIn()
  assert.equal(prompts.length, 0)
  state.passengerOrder = ''
  await signIn()
  await signIn()
  assert.equal(prompts.length, 1)
})

test('leaving the driver page after a shift needs one press to switch to the passenger side', async (t) => {
  // The driver page opened because of the shift, while the saved preference was still passenger.
  const store = { 'preferred-role': 'passenger' }
  const opened = []
  Object.assign(wx, {
    getStorageSync: (key) => store[key] ?? '',
    setStorageSync: (key, value) => (store[key] = value),
    getAccountInfoSync: () => ({ miniProgram: { version: '1.0.0', envVersion: 'release' } }),
    setBackgroundColor: noop,
    setNavigationBarColor: noop,
    reLaunch: ({ url }) => opened.push(url),
  })
  t.mock.method(api, 'request', async () => ({
    ...session,
    driver: { online: false, count: 0, name: '师傅', plate: '吉H12345' },
  }))
  const page = open('driver')
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  await flush()
  page.onHide()
  const account = open('account')
  await account.load()
  assert.equal(account.data.role, 'driver')
  assert.equal(account.data.canSwap, true)
  account.swap()
  assert.deepEqual(opened, ['/pages/passenger/index'])
  assert.equal(store['preferred-role'], 'passenger')
})

test('every loading and sign-in screen draws the logo at one fixed size', () => {
  const fs = require('node:fs')
  for (const name of ['entry', 'passenger', 'driver']) {
    const markup = fs.readFileSync('frontend/miniprogram/pages/' + name + '/index.wxml', 'utf8')
    const logos = markup.match(/<image class="(?:entry-)?logo"[^>]*>/g)
    assert.ok(logos.length)
    for (const logo of logos) assert.match(logo, /style="width:66px;height:66px"/)
  }
})
