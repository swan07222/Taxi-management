// Regressions for the driver page review: failure states, papers, location, receipts and copy.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { config } = require('../.test-build/config')
config.environment = 'test'
const api = require('../.test-build/services/api')
const { DriverController } = require('../.test-build/pages/driver/controller')
const rules = require('../.test-build/pages/driver/rules')
const { present } = require('../.test-build/pages/driver/view')
const flush = () => new Promise((resolve) => setImmediate(resolve))
const noop = () => {}
const location = { latitude: 42, longitude: 129, name: '广场' }
const far = { latitude: 42.02, longitude: 129, name: '远处' }
const session = {
  uid: 'fixture',
  verified: true,
  radius: 2500,
  passengerOrder: '',
  driverOrder: '',
  driver: { online: true, count: 0 },
}
const trip = (status = 'accepted', id = 'o') => ({
  id,
  status,
  pickup: location,
  destination: far,
  phone: '138****0000',
  createdAt: Date.now(),
})
const template = fs.readFileSync('frontend/miniprogram/pages/driver/index.wxml', 'utf8')
let toasts, registered, dialled
global.Page = (def) => {
  registered = def
}
test.beforeEach(() => {
  toasts = []
  dialled = []
  global.wx = {
    getStorageSync: () => false,
    setStorageSync: noop,
    removeStorageSync: noop,
    requirePrivacyAuthorize: async () => {},
    getLocation: async () => location,
    startLocationUpdate: async () => {},
    stopLocationUpdate: noop,
    onLocationChange: noop,
    offLocationChange: noop,
    onNetworkStatusChange: noop,
    offNetworkStatusChange: noop,
    setKeepScreenOn: noop,
    showToast: ({ title }) => toasts.push(title),
    vibrateLong: noop,
    vibrateShort: noop,
    setInnerAudioOption: noop,
    createInnerAudioContext: () => ({ stop: noop, play: noop, destroy: noop }),
    makePhoneCall: ({ phoneNumber }) => dialled.push(phoneNumber),
    reLaunch: noop,
    setBackgroundColor: noop,
    setNavigationBarColor: noop,
  }
})
function driver(t) {
  const data = {}
  const c = new DriverController({ render: (v) => Object.assign(data, v), leave: assert.fail })
  t.after(() => c.close())
  return { c, data }
}
function open() {
  const file = require.resolve('../.test-build/pages/driver/index')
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

test('H1: a failed reload keeps the trip, its contact and emergency button on screen', async (t) => {
  let fail = false
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (fail) throw new api.ApiError('网络异常，请检查网络后重试', 'NETWORK')
    if (action === 'login') return { ...session, driverOrder: 'o' }
    if (action === 'get') return trip()
    return {}
  })
  const { c, data } = driver(t)
  await c.show()
  assert.equal(data.phase, 'enRoute')
  fail = true
  await c.show()
  assert.equal(data.ready, true)
  assert.equal(data.phase, 'enRoute')
  assert.match(data.connection, /网络异常/)
  assert.equal(data.phone, '138****0000')
  // The first load has nothing to keep, so it still shows the retry screen, now with 紧急求助.
  const splash = template.slice(template.indexOf('wx:if="{{!ready}}"'), template.indexOf('<block wx:else>'))
  assert.match(splash, /bindtap="sos"[^>]*>.*紧急求助/)
  assert.ok(
    template.lastIndexOf('<sos-dialog') > template.lastIndexOf('</block>'),
    'SOS dialog outside ready',
  )
})

test('H2: papers expiring mid-shift show the papers card and 收车, not a reconnect loop', async (t) => {
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return session
    if (action === 'nearby')
      throw new api.ApiError('证照已过期，请在「司机资料」中更新后再接单', 'PAPERS_EXPIRED')
    return {}
  })
  const { c, data } = driver(t)
  await c.show()
  assert.equal(await c.refresh(), 60000)
  assert.equal(data.connection, '')
  assert.equal(data.papersExpired, true)
  assert.equal(data.text, '证照已过期')
  assert.match(data.papers, /证照已过期/)
  assert.deepEqual(data.offers, [])
  assert.match(template, /papers&&\(phase==='offline'\|\|papersExpired\)/)
  assert.match(template, /wx:if="{{papersExpired}}"[^>]*bindtap="toggleDuty">收车/)
  assert.deepEqual(
    rules.refreshFailure('PAPERS_EXPIRED', { hasOrder: false, listening: true, outdated: true }),
    {
      kind: 'papers',
    },
  )
})

test('L11: expired papers stop 开始接单 before any GPS wait or request', async (t) => {
  const calls = []
  t.mock.method(api, 'request', async (action) => {
    calls.push(action)
    if (action === 'login')
      return {
        ...session,
        driver: { online: false, count: 0, papers: { expired: ['license'], expiring: [] } },
      }
    return {}
  })
  const fixes = t.mock.method(wx, 'getLocation')
  const { c } = driver(t)
  await c.show()
  await c.duty()
  assert.deepEqual(calls, ['login'])
  assert.equal(fixes.mock.callCount(), 0)
  assert.match(toasts.at(-1), /证照已过期/)
})

test('M2: 已到达 never sends a position older than half a minute', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action, input) => {
    sent.push(input)
    return { id: 'o', status: 'arrived' }
  })
  const { c } = driver(t)
  c.order = trip()
  c.current = far
  const real = Date.now
  t.mock.method(Date, 'now', () => real() + 60000)
  await c.advance('arrive')
  assert.deepEqual(sent[0].location, { ...location, name: '当前位置' })
  // Without any fix the server uses the last reported position instead.
  wx.getLocation = async () => {
    throw Error('timeout')
  }
  c.order = trip()
  await c.advance('arrive')
  assert.deepEqual(sent[1], { id: 'o' })
})

test('M3/M4: a refused permission and a missing fix get different copy and actions', async (t) => {
  t.mock.method(api, 'request', async (action) =>
    action === 'login' ? { ...session, driver: { online: false } } : {},
  )
  wx.getLocation = async () => {
    throw Error('fail')
  }
  wx.getSetting = async () => ({ authSetting: { 'scope.userLocation': true } })
  const { c, data } = driver(t)
  await c.show()
  await c.duty()
  assert.equal(data.locationOff, true)
  assert.equal(data.locationDenied, false)
  assert.equal(data.text, '定位中断')
  wx.getSetting = async () => ({ authSetting: { 'scope.userLocation': false } })
  await c.duty()
  assert.equal(data.locationDenied, true)
  assert.equal(data.text, '定位未授权')
  assert.match(template, /locationOff&&locationDenied}}" class="btn btn-outline" bindtap="settings"/)
  assert.match(template, /bindtap="relocate">重新定位/)
  // The trip card offers the settings page too.
  assert.match(template, /locationOff&&locationDenied}}" class="problem btn-text" bindtap="settings"/)
})

test('M5: the planned pickup route survives a reload of the same trip step', async (t) => {
  let status = 'accepted'
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, driverOrder: 'o' }
    if (action === 'get') return trip(status)
    return {}
  })
  const { c } = driver(t)
  await c.show()
  c.route = [location, far]
  await c.show()
  assert.deepEqual(c.route, [location, far])
  status = 'arrived'
  await c.show()
  assert.deepEqual(c.route, [])
})

test('L1/L2: a reload closes the decline sheet quietly and a new booking hides the old receipt', async (t) => {
  let show
  t.mock.method(DriverController.prototype, 'show', async function () {
    show = this
  })
  const page = open()
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  const c = show
  c.session = session
  c.visible = true
  const now = api.now()
  c.offers = [
    { id: 'a', assignedUntil: now + 60000, createdAt: now, expiresAt: now + 300000, meters: 9, pickup: 'p' },
  ]
  c.offersCleared = false
  c.paint()
  page.decline({ detail: { id: 'a' } })
  assert.equal(page.data.declineSheet, true)
  c.clearOffers()
  c.paint()
  assert.equal(page.data.declineSheet, false)
  assert.equal(toasts.length, 0, 'no 指派已结束 for an assignment that is still open')
  page.setData({ showReceipt: true, summary: { fare: '9.00' } })
  c.order = trip()
  c.paint()
  assert.equal(page.data.showReceipt, false)
  assert.equal(page.data.summary, null)
})

test('L3: a lost 结束行程 reply still shows the receipt once the trip is completed', async (t) => {
  t.mock.method(api, 'request', async (action) => {
    if (action === 'complete') throw new api.ApiError('网络异常', 'NETWORK')
    if (action === 'get')
      return { ...trip('completed'), trip: { meters: 1000, seconds: 300, fare: { total: 1200, lines: [] } } }
    return {}
  })
  const { c, data } = driver(t)
  c.order = trip('riding')
  await c.advance('complete')
  await flush()
  assert.equal(data.showReceipt, true)
  assert.equal(data.lastId, 'o')
  assert.equal(c.order, null)
})

test('L4: losing a call says it may also have ended', async (t) => {
  const { c } = driver(t)
  c.visible = true
  t.mock.method(c, 'show', async () => {})
  await c.failed(new api.ApiError('已被其他司机接单或订单已结束', 'ORDER_TAKEN'))
  assert.equal(toasts.at(-1), '这单已被其他司机接走或已结束')
})

test('L5/L6: a GPS report keeps a server error and stamps the first fix time', async (t) => {
  let report
  t.mock.method(api, 'request', async (action) => (action === 'login' ? session : {}))
  const { c, data } = driver(t)
  c.tracker.start = async (_, reported) => {
    report = reported
  }
  await c.show()
  assert.equal(data.gpsWaiting, false)
  c.connection = '服务繁忙'
  report(far)
  assert.equal(data.connection, '服务繁忙')
  assert.match(template, /class="fix {{gpsWaiting\?'fix-wait':''}}"/)
})

test('L8: a break taken elsewhere still starts the rest clock', async (t) => {
  const stored = new Map()
  wx.getStorageSync = (key) => stored.get(key) ?? false
  wx.setStorageSync = (key, value) => stored.set(key, value)
  t.mock.method(api, 'request', async (action) =>
    action === 'login' ? { ...session, driver: { online: true, paused: true } } : {},
  )
  const { c, data } = driver(t)
  await c.show()
  assert.equal(data.phase, 'paused')
  assert.match(data.rest, /已休息 0 分钟/)
  assert.ok(stored.get('driver-paused-at') > 0)
  assert.match(template, /{{rest\?rest\+' · ':''}}暂停接单/)
})

test('L10: the cancel hint names only the configured hand-back reasons', () => {
  assert.equal(
    rules.cancelHint(['车辆故障', '无法联系乘客'], ['车辆故障', '道路无法通行']),
    '请选择原因，取消后将通知乘客。车辆故障时，这单会转给其他司机。',
  )
  assert.equal(rules.cancelHint(['无法联系乘客'], ['车辆故障']), '请选择原因，取消后将通知乘客。')
  assert.match(template, /hint="{{cancelHint}}"/)
})

test('L12: a phone number that arrives after leaving the page never dials', async (t) => {
  const reply = Promise.withResolvers()
  t.mock.method(api, 'request', () => reply.promise)
  const { c } = driver(t)
  c.visible = true
  c.order = trip()
  const contact = c.contact()
  c.leave()
  reply.resolve({ phone: '13800138000', masked: false })
  await contact
  assert.deepEqual(dialled, [])
})

test('S1: a fast car whose stored position lags keeps its offers', () => {
  assert.deepEqual(
    rules.refreshFailure('OUT_OF_RANGE', { hasOrder: false, listening: true, outdated: false }),
    {
      kind: 'moving',
    },
  )
  assert.equal(
    rules.refreshFailure('OUT_OF_RANGE', { hasOrder: true, listening: false, outdated: false }).kind,
    'show',
  )
})

test('S3: 收车 asks first and a cancelled prompt keeps the shift', async (t) => {
  let asked = 0
  wx.showModal = async () => {
    asked++
    return { confirm: false }
  }
  let show
  t.mock.method(DriverController.prototype, 'show', async function () {
    show = this
  })
  const duty = t.mock.method(DriverController.prototype, 'duty', async () => {})
  const page = open()
  page.onLoad()
  t.after(() => page.onUnload())
  page.onShow()
  show.session = session
  page.toggleDuty()
  await flush()
  assert.equal(asked, 1)
  assert.equal(duty.mock.callCount(), 0)
})

test('M6/L14: call subscriptions need background location and any tap unlocks alert audio', async (t) => {
  const page = open()
  assert.equal(config.background, false)
  assert.equal(page.data.alertsEnabled, false)
  let players = 0
  wx.setInnerAudioOption = noop
  wx.createInnerAudioContext = () => {
    players++
    return { stop: noop, play: noop, destroy: noop }
  }
  const { c } = driver(t)
  c.prepareAudio()
  assert.equal(players, 0, 'off duty needs no player')
  c.session = session
  c.prepareAudio()
  assert.equal(players, 1)
  assert.match(template, /<view class="workspace" bindtap="unlock">/)
})

test('copy: money reads ¥12.00, SOS reads 紧急求助 and fare lists have real keys', () => {
  const visible = template.replace(/<!--[\s\S]*?-->/g, '')
  assert.doesNotMatch(visible, / 元</)
  assert.doesNotMatch(visible, /SOS 求助|当前表计|¥ /)
  assert.doesNotMatch(visible, /wx:key="index"/)
  assert.match(visible, /fatigue&&phase!=='offline'/)
  const shown = present({
    session: { radius: 2500, driver: { online: true } },
    phase: 'enRoute',
    order: { ...trip(), estimate: { meters: 3000, fare: 1250 } },
    offers: [],
    spotlight: '',
    current: null,
    updatedAt: 0,
    connection: '',
    locationOff: false,
    sound: true,
    firstRun: false,
    now: Date.now(),
  })
  assert.equal(shown.estimate, '3.0 公里 · 约 ¥12.50')
  const contact = template.indexOf('class="contact row"')
  assert.ok(
    contact > 0 && contact < template.indexOf('<text class="caption">上车地点'),
    'the passenger row comes before the stops',
  )
})

test('the trip and pickup maps fill the screen and frame their markers above the card', (t) => {
  const template = fs.readFileSync('frontend/miniprogram/pages/driver/index.wxml', 'utf8')
  const styles = fs.readFileSync('frontend/miniprogram/pages/driver/index.wxss', 'utf8')
  assert.doesNotMatch(template, /include-points/)
  assert.match(styles, /\.job-map \{ position: absolute; inset: 0; \}/)
  assert.match(styles, /\.shift-map\.shift-live \.duty-map \{ top: -100vh; bottom: -100vh;/)
  const frames = [],
    offsets = []
  global.wx.createSelectorQuery = () => {
    const q = { in: () => q, select: () => q, boundingClientRect: () => q }
    q.exec = (cb) => cb([{ top: 0, bottom: 800, height: 800 }, { top: 520 }])
    return q
  }
  global.wx.createMapContext = () => ({
    includePoints: (o) => frames.push(o),
    setCenterOffset: ({ offset }) => offsets.push(offset),
  })
  const p = open()
  p.onLoad()
  t.after(() => p.onUnload?.())
  const a = { latitude: 42, longitude: 129 },
    b = { latitude: 42.01, longitude: 129.01 }
  Object.assign(p.data, { phase: 'accepted', pickupPoint: a, pickupBounds: [a, b] })
  p.frameJob()
  assert.deepEqual(frames[0].padding, [110, 56, 316, 56])
  p.frameJob()
  assert.equal(frames.length, 1, 'unchanged markers keep the camera')
  // A lone pickup marker sits in the middle of the open part of the map.
  p.data.pickupBounds = []
  p.frameJob()
  assert.deepEqual(offsets, [[0.5, 0.325]])
  // During the trip a recent pan by the driver is left alone.
  Object.assign(p.data, { phase: 'riding', tripMap: { points: [a, { ...b, latitude: 42.02 }] } })
  p.jobRegion({ type: 'begin', causedBy: 'gesture' })
  p.frameJob()
  assert.equal(frames.length, 1)
})
