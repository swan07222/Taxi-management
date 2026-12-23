// Regressions for the passenger page review: full-screen map, position dot and small flow fixes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { config } = require('../.test-build/config')
config.environment = 'test'
const api = require('../.test-build/services/api')
const { PassengerController } = require('../.test-build/pages/passenger/controller')
const { present, meters, cancelNotice } = require('../.test-build/pages/passenger/view')
const noop = () => {}
const location = { latitude: 42, longitude: 129, name: '广场' }
const elsewhere = { latitude: 42.01, longitude: 129.01, name: '南门' }
const session = { uid: 'fixture', verified: true, radius: 2500, passengerOrder: '', driverOrder: '' }
const ride = (id, status = 'accepted', extra = {}) => ({
  id,
  status,
  pickup: location,
  destination: elsewhere,
  createdAt: Date.now(),
  expiresAt: Date.now() + 300000,
  driver: { name: '师傅', plate: '吉H12345', model: '捷达', location: elsewhere },
  ...extra,
})
const template = fs.readFileSync('frontend/miniprogram/pages/passenger/index.wxml', 'utf8')
const styles = fs.readFileSync('frontend/miniprogram/pages/passenger/index.wxss', 'utf8')
let registered, toasts, modals
global.Page = (def) => {
  registered = def
}
test.beforeEach(() => {
  toasts = []
  modals = []
  global.wx = {
    getStorageSync: () => false,
    setStorageSync: noop,
    removeStorageSync: noop,
    requirePrivacyAuthorize: async () => {},
    getLocation: async () => location,
    onNetworkStatusChange: noop,
    offNetworkStatusChange: noop,
    showToast: ({ title }) => toasts.push(title),
    showModal: async (o) => {
      modals.push(o)
      return { confirm: o.answer ?? true }
    },
    makePhoneCall: noop,
    reLaunch: noop,
  }
})
function passenger(t) {
  const data = {}
  const c = new PassengerController({ render: (v) => Object.assign(data, v), leave: noop })
  t.after(() => c.hide())
  return { c, data }
}
function page() {
  const file = require.resolve('../.test-build/pages/passenger/index')
  delete require.cache[file]
  require(file)
  return {
    ...registered,
    data: structuredClone(registered.data),
    setData(data, done) {
      Object.assign(this.data, data)
      done?.()
    },
  }
}

test('the map fills the whole screen in every phase and the pin follows the map centre offset', () => {
  assert.doesNotMatch(template, /mapBottom/)
  assert.match(template, /<view class="map-zone">/)
  assert.match(styles, /\.map-zone \{ position: absolute; inset: 0;/)
  assert.match(template, /class="pin" style="top:\{\{centerY\}\}%"/)
  // The trip camera is framed by the page above the panel, not re-fitted by the attribute.
  assert.doesNotMatch(template, /include-points/)
  const p = page()
  assert.equal(p.data.centerY, 50)
})

test('the pin and the map centre move into the uncovered part of a full-screen map', (t) => {
  const offsets = []
  global.wx.createSelectorQuery = () => {
    const q = {
      in: () => q,
      select: () => q,
      boundingClientRect: () => q,
      exec: (cb) => cb([{ top: 0, height: 800 }, { top: 480 }]),
    }
    return q
  }
  global.wx.createMapContext = () => ({
    setCenterOffset: ({ offset, success }) => {
      offsets.push(offset)
      success()
    },
  })
  const p = page()
  p.data.ready = true
  p.fitMap(false)
  assert.deepEqual(offsets, [[0.5, 0.3]])
  assert.equal(p.data.centerY, 30)
  // A panel covering most of the screen is clamped to WeChat's allowed range.
  global.wx.createSelectorQuery = () => {
    const q = { in: () => q, select: () => q, boundingClientRect: () => q }
    q.exec = (cb) => cb([{ top: 0, height: 800 }, { top: 200 }])
    return q
  }
  p.fitMap(false)
  assert.deepEqual(offsets.at(-1), [0.5, 0.25])
  assert.equal(p.data.centerY, 25)
  t.diagnostic('offsets ' + JSON.stringify(offsets))
})

test('the trip map frames all markers above the panel once, and not while the passenger pans', () => {
  const frames = []
  global.wx.createSelectorQuery = () => {
    const q = { in: () => q, select: () => q, boundingClientRect: () => q }
    q.exec = (cb) => cb([{ top: 0, height: 800 }, { top: 500 }])
    return q
  }
  global.wx.createMapContext = () => ({ includePoints: (o) => frames.push(o) })
  const p = page()
  Object.assign(p.data, { ready: true, phase: 'matched', points: [location, elsewhere] })
  p.fitMap(false, true)
  assert.equal(frames.length, 1)
  assert.deepEqual(frames[0].padding, [110, 56, 336, 56])
  p.fitMap(false, true)
  assert.equal(frames.length, 1, 'unchanged points do not snap the camera back')
  p.tripRegion({ type: 'begin', causedBy: 'gesture' })
  p.data.points = [location, { ...elsewhere, latitude: 42.02 }]
  p.fitMap(false, true)
  assert.equal(frames.length, 1, 'a recent pan keeps the passenger view')
})

test('the passenger position is drawn as its own dot on the map, not on the receipt', () => {
  const view = present({ session, phase: 'idle', order: null, pickup: elsewhere, recent: [], here: location })
  const dot = view.markers.find((m) => m.id === 3)
  assert.ok(dot)
  assert.equal(dot.iconPath, '/assets/here.png')
  assert.equal(dot.latitude, location.latitude)
  assert.ok(fs.existsSync('frontend/miniprogram/assets/here.png'))
  const done = present({ session, phase: 'done', order: ride('a', 'completed'), recent: [], here: location })
  assert.ok(!done.markers.some((m) => m.id === 3))
  const matched = present({ session, phase: 'matched', order: ride('a'), recent: [], here: location })
  assert.deepEqual(
    matched.markers.map((m) => m.id),
    [1, 2, 3],
  )
})

test('locating stores the position dot and refreshes it at most every 30 seconds', async (t) => {
  let fixes = 0
  global.wx.getLocation = async () => (fixes++, location)
  t.mock.method(api, 'request', async (action) => (action === 'reverse' ? { address: '广场' } : {}))
  const { c, data } = passenger(t)
  c.session = session
  await c.locate()
  assert.equal(c.here.latitude, location.latitude)
  assert.ok(data.markers.some((m) => m.id === 3))
  const before = fixes
  await c.refresh()
  assert.equal(fixes, before, 'a fresh fix is not repeated within 30 s')
})

test('a failed refresh after the trip loaded keeps the trip and its SOS on screen', async (t) => {
  t.mock.method(api, 'watchOrder', () => noop)
  let fail = false
  t.mock.method(api, 'request', async (action) => {
    if (fail) throw new api.ApiError('网络异常', 'NETWORK')
    if (action === 'login') return { ...session, passengerOrder: 'a' }
    if (action === 'get') return ride('a')
    return {}
  })
  const { c, data } = passenger(t)
  await c.show()
  assert.equal(data.phase, 'matched')
  fail = true
  await c.show()
  assert.equal(data.ready, true)
  assert.equal(data.phase, 'matched')
  assert.ok(data.connection)
  // The first-load splash still offers the emergency button.
  assert.match(template, /<view wx:if="\{\{!ready\}\}" class="state">[\s\S]*?bindtap="sos"[\s\S]*?<\/view>/)
})

test('a network failure while naming the pickup offers a retry instead of "no address here"', async (t) => {
  let down = true
  t.mock.method(api, 'request', async (action) => {
    if (action !== 'reverse') return {}
    if (down) throw new api.ApiError('网络异常', 'NETWORK')
    return { address: '南门' }
  })
  const { c, data } = passenger(t)
  c.session = session
  await c.moved(elsewhere)
  assert.equal(data.unnamed, true)
  assert.equal(data.lookupFailed, true)
  assert.match(template, /bindtap="retryLookup"/)
  down = false
  await c.retryLookup()
  assert.equal(data.unnamed, false)
  assert.equal(data.lookupFailed, false)
  assert.equal(c.pickup.name, '南门')
})

test('a destination equal to the pickup is refused with a message', async (t) => {
  t.mock.method(api, 'request', async () => ({}))
  const { c } = passenger(t)
  c.session = session
  c.pickup = location
  c.recent = [location]
  c.pickRecent(0)
  assert.equal(c.destination, null)
  assert.deepEqual(toasts, ['目的地与上车点相同'])
})

test('the masked-number notice is confirmed before dialling and a refusal does not dial', async (t) => {
  let dialled = 0
  global.wx.makePhoneCall = () => dialled++
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, passengerOrder: 'a' }
    if (action === 'get') return ride('a')
    if (action === 'contact') return { phone: '10086', masked: true }
    return {}
  })
  t.mock.method(api, 'watchOrder', () => noop)
  const { c } = passenger(t)
  await c.show()
  global.wx.showModal = async (o) => (modals.push(o), { confirm: false })
  await c.contact()
  assert.equal(dialled, 0)
  assert.match(modals[0].content, /通话可能被录音/)
})

test('copy and formatting are consistent on the passenger page', () => {
  assert.equal(meters(999.6), '1.0 公里')
  assert.equal(meters(999.4), '999 米')
  assert.match(cancelNotice({ status: 'accepted', freeCancelUntil: 0 }, Date.now()), /您的取消记录/)
  const noRadius = present({ session: { ...session, radius: 0 }, phase: 'idle', available: 3, recent: [] })
  assert.equal(noRadius.nearby, '附近有 3 辆空车')
  assert.doesNotMatch(template, / 元</)
  assert.doesNotMatch(template, /¥ /)
  assert.doesNotMatch(template, /为你/)
  assert.doesNotMatch(template, / role="/)
  assert.doesNotMatch(template, /'\+searchRadius\+' 内/)
  assert.doesNotMatch(template, /提交中…/)
  assert.doesNotMatch(template, /stars>0/)
  assert.doesNotMatch(template, /sheet-chevron/)
  assert.match(template, /<textarea[^>]* fixed /)
  const view = present({ session, phase: 'calling', order: ride('a', 'pending'), recent: [] })
  assert.ok(!('progress' in view) && !('step' in view))
})

test('the done screen only offers the services that remain and the note is shown after booking', () => {
  const view = present({
    session,
    phase: 'matched',
    order: ride('a', 'accepted', { note: '在南门等' }),
    recent: [],
  })
  assert.equal(view.sentNote, '在南门等')
  assert.match(template, /wx:if="\{\{canContact\}\}" class="service-chip[^>]*bindtap="callDriver"/)
  assert.match(template, /wx:if="\{\{!complained\}\}" class="service-chip[^>]*bindtap="openComplaint"/)
})

test('rating tags beyond the limit explain why they did not toggle', () => {
  const p = page()
  p.data.picked = ['a', 'b', 'c', 'd']
  p.tag({ currentTarget: { dataset: { t: 'e' } } })
  assert.equal(p.data.picked.length, 4)
  assert.match(toasts[0], /最多选/)
})

test('closing the complaint sheet with text asks before discarding it', async () => {
  const p = page()
  Object.assign(p.data, { complaining: true, complaint: '司机绕路了很多' })
  global.wx.showModal = async (o) => (modals.push(o), { confirm: false })
  await p.closeComplaint()
  assert.equal(p.data.complaining, true)
  global.wx.showModal = async () => ({ confirm: true })
  await p.closeComplaint()
  assert.equal(p.data.complaining, false)
})

test('the note keyboard opens only on request, not on every reopen of the options', () => {
  const p = page()
  p.openNote()
  assert.equal(p.data.noteFocus, true)
  p.noteBlur()
  assert.equal(p.data.noteFocus, false)
  assert.match(template, /focus="\{\{noteFocus&&!sosOpen\}\}"/)
})

test('an interrupted map gesture does not leave booking disabled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { c } = passenger(t)
  c.session = session
  c.beginGesture()
  assert.equal(c.resolving, true)
  t.mock.timers.tick(5000)
  assert.equal(c.resolving, false)
})

test('a dragged pickup survives leaving the page while its address is still loading', async (t) => {
  const { c } = passenger(t)
  const slow = Promise.withResolvers()
  let lookups = 0
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return session
    if (action === 'reverse') {
      if (++lookups === 2) return slow.promise
      return { address: input.location.latitude === 42.5 ? '远处路口' : '广场' }
    }
    return {}
  })
  await c.show()
  assert.equal(c.pickup.name, '广场')
  void c.endGesture(Promise.resolve({ latitude: 42.5, longitude: 129.5 }))
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(lookups, 2)
  c.hide()
  await c.show()
  assert.equal(c.pickup.name, '远处路口')
  assert.equal(c.pickup.latitude, 42.5)
  slow.resolve({ address: '过期结果' })
})

test('a booking key is dropped once the server says no call is open', async (t) => {
  const { c } = passenger(t)
  const keys = []
  t.mock.method(api, 'watchOrder', () => noop)
  t.mock.method(api, 'subscribeTrip', async () => [])
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'login') return session
    if (action === 'reverse') return { address: '广场' }
    if (action === 'create') {
      keys.push(input.requestId)
      throw Object.assign(Error('连接失败'), { code: 'NETWORK' })
    }
    return {}
  })
  await c.show()
  await assert.rejects(c.call())
  await assert.rejects(c.call())
  // An immediate retry repeats the key, so a lost reply cannot book twice.
  assert.equal(keys[0], keys[1])
  await c.show()
  await assert.rejects(c.call())
  assert.notEqual(keys[2], keys[0])
})

test('undoing a block does not carry over to the next trip', (t) => {
  const { c, data } = passenger(t)
  c.session = session
  data.undoId = 'driver-1'
  c.order = ride('second')
  c.paint()
  assert.equal(data.undoId, '')
})

test('a new map element gets the centre offset again, so the pin marks the real pickup', () => {
  let offsets = 0
  Object.assign(global.wx, {
    createMapContext: () => ({
      setCenterOffset: ({ success }) => {
        offsets++
        success()
      },
    }),
    createSelectorQuery: () => {
      const query = {
        in: () => query,
        select: () => query,
        boundingClientRect: () => query,
        exec: (done) =>
          done([
            { top: 0, height: 800 },
            { top: 480, height: 320 },
          ]),
      }
      return query
    },
    getWindowInfo: () => ({ windowWidth: 375, windowHeight: 800 }),
  })
  let view
  const file = require.resolve('../.test-build/pages/passenger/controller')
  const original = require.cache[file].exports.PassengerController
  require.cache[file].exports.PassengerController = class {
    constructor(v) {
      view = v
    }
  }
  try {
    const p = page()
    p.paintBar = noop
    p.onLoad()
    view.render({ ready: true })
    assert.equal(p.data.centerY, 30)
    assert.equal(offsets, 1)
    view.render({ connection: 'x' })
    assert.equal(offsets, 1)
    view.render({ ready: false })
    view.render({ ready: true })
    assert.equal(p.data.centerY, 30)
    assert.equal(offsets, 2)
  } finally {
    require.cache[file].exports.PassengerController = original
  }
})
