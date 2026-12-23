// Regressions from a screen recording of the demo: pickup and map out of step, dark-mode buttons
// and places without an address.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { config } = require('../.test-build/config')
config.environment = 'test'
const api = require('../.test-build/services/api')
const { PassengerController } = require('../.test-build/pages/passenger/controller')
const { present } = require('../.test-build/pages/passenger/view')
const { choose } = require('../.test-build/services/location')
const { local } = require('../.test-build/services/local')
const demo = require('../.test-build/services/demo')

const noop = () => {}
const here = { latitude: 40.12, longitude: 124.38, name: '当前位置' }
const pin = { latitude: 40.15, longitude: 124.35 }
const session = { uid: 'fixture', verified: true, radius: 2500, passengerOrder: '', driverOrder: '' }
const read = (file) => fs.readFileSync('frontend/miniprogram/' + file, 'utf8')
const flush = () => new Promise((resolve) => setImmediate(resolve))
let storage, picked, registered
global.Page = (def) => (registered = def)

test.beforeEach(() => {
  storage = new Map()
  picked = []
  global.wx = {
    getStorageSync: (k) => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: (k) => storage.delete(k),
    requirePrivacyAuthorize: async () => {},
    getLocation: async () => here,
    chooseLocation: async (options) => {
      picked.push(options)
      throw { errMsg: 'chooseLocation:fail cancel' }
    },
    onNetworkStatusChange: noop,
    offNetworkStatusChange: noop,
    showToast: noop,
  }
})
function passenger(t) {
  const data = {}
  const centered = []
  const c = new PassengerController({
    render: (v) => Object.assign(data, v),
    leave: noop,
    center: (p) => centered.push(p),
  })
  c.session = session
  t.after(() => c.hide())
  return { c, data, centered }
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

test('更改地点 brings a map panned after the trip back to the pickup', async (t) => {
  t.mock.method(api, 'request', async () => ({ address: '当前位置' }))
  const { c, data, centered } = passenger(t)
  await c.locate()
  assert.equal(centered.length, 0, 'an untouched map follows its bound coordinates')
  c.adrift = true
  c.home()
  await flush()
  await flush()
  assert.equal(data.pickup, '当前位置')
  assert.equal(centered.length, 1)
  assert.equal(centered[0].latitude, here.latitude)
  assert.equal(c.adrift, false)
})

test('on a cancelled trip, a pan then 更改地点 moves the real map', async (t) => {
  let order = { id: 'a', status: 'pending', pickup: here, destination: null, expiresAt: Date.now() + 60000 }
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return { ...session, passengerOrder: 'a' }
    if (action === 'get') return order
    if (action === 'cancel') return void (order = { ...order, status: 'cancelled' })
    return { address: '当前位置' }
  })
  const moves = []
  const q = { in: () => q, select: () => q, boundingClientRect: () => q, exec: (cb) => cb([null, null]) }
  wx.createSelectorQuery = () => q
  wx.createMapContext = () => ({ moveToLocation: (p) => moves.push(p) })
  wx.showModal = async () => ({ confirm: true })
  wx.showActionSheet = async () => ({ tapIndex: 0 })
  const p = page()
  p.onLoad()
  t.after(() => p.onUnload())
  p.onShow()
  await flush()
  await flush()
  assert.equal(p.data.phase, 'calling')
  await p.cancel()
  await flush()
  assert.equal(p.data.phase, 'closed')
  // The app's own map updates are not a pan, a finger is.
  p.region({ type: 'end', detail: { type: 'end', causedBy: 'update' } })
  p.region({ type: 'end', detail: { type: 'end', causedBy: 'drag' } })
  moves.length = 0
  p.home()
  await flush()
  await flush()
  assert.equal(p.data.phase, 'idle')
  assert.equal(p.data.pickup, '当前位置')
  assert.deepEqual(moves, [{ latitude: here.latitude, longitude: here.longitude }])
})

test('a pin without an address can be confirmed and booked', async (t) => {
  const created = []
  t.mock.method(api, 'request', async (action, input) => {
    if (action === 'create') created.push(input)
    return action === 'reverse' ? { address: '' } : {}
  })
  const { c, data } = passenger(t)
  await c.endGesture(Promise.resolve(pin))
  assert.equal(data.unnamed, true)
  assert.equal(data.pickup, '')
  c.usePin()
  assert.equal(data.unnamed, false)
  assert.equal(data.pickup, '地图选点')
  assert.deepEqual(c.pickup, { ...pin, name: '地图选点' })
  // Two unnamed pins far apart are different places.
  c.destination = { ...here, name: '地图选点' }
  c.usePin()
  assert.ok(c.destination)
  await c.call().catch(noop)
  assert.deepEqual(created[0].pickup, { ...pin, name: '地图选点' })
})

test('the place picker opens at the pin and closing it keeps the pin', async (t) => {
  t.mock.method(api, 'request', async (action) => (action === 'login' ? session : { address: '' }))
  const { c, data } = passenger(t)
  await c.endGesture(Promise.resolve(pin))
  await c.search('pickup')
  assert.deepEqual(picked, [pin])
  await c.show()
  assert.equal(data.unnamed, true)
  assert.equal(data.mapLat, pin.latitude)
  await assert.rejects(choose())
  assert.deepEqual(picked[1], {})
})

test('choosing a pickup zooms a zoomed-out map back in', async (t) => {
  t.mock.method(api, 'request', async () => ({ address: '当前位置' }))
  const { c, data } = passenger(t)
  data.mapScale = 11
  await c.locate()
  assert.equal(data.mapScale, 16)
  assert.match(read('pages/passenger/index.wxml'), /id="map"[^>]*scale="\{\{mapScale\}\}"/)
})

test('while calling, the map puts the pickup in the middle of the radar', () => {
  const offsets = []
  const q = { in: () => q, boundingClientRect: () => q }
  let selected = []
  q.select = (name) => {
    selected.push(name)
    return q
  }
  q.exec = (cb) =>
    cb([
      { top: 0, height: 800 },
      { top: 320, height: 240 },
    ])
  wx.createSelectorQuery = () => q
  wx.createMapContext = () => ({
    setCenterOffset: ({ offset, success }) => {
      offsets.push(offset)
      success()
    },
  })
  const p = page()
  Object.assign(p.data, { ready: true, phase: 'calling' })
  p.fitMap(false)
  assert.deepEqual(selected, ['.stage', '.search-radar'])
  assert.deepEqual(offsets, [[0.5, 0.55]])
})

test('the pickup marker always stands upright on its tip', () => {
  const order = { id: 'a', status: 'cancelled', pickup: here, expiresAt: 0 }
  const view = present({ session, phase: 'closed', order, pickup: here, recent: [] })
  const marker = view.markers.find((m) => m.id === 1)
  assert.equal(marker.rotate, 0)
  assert.deepEqual(marker.anchor, { x: 0.5, y: 1 })
})

test('at night the menu button is dark over the light map and white on dark screens', () => {
  storage.set('driver-theme', 'dark')
  const { isDark } = require('../.test-build/services/display')
  assert.equal(isDark(), true)
  let front
  wx.setNavigationBarColor = ({ frontColor }) => (front = frontColor)
  const p = page()
  const color = (data) => {
    Object.assign(p.data, { ready: true, phase: 'idle', mapLat: here.latitude, elder: false }, data)
    p.paintBar()
    return front
  }
  assert.equal(color({}), '#000000')
  assert.equal(color({ phase: 'closed' }), '#000000')
  assert.equal(color({ phase: 'calling' }), '#ffffff')
  assert.equal(color({ phase: 'done' }), '#ffffff')
  assert.equal(color({ ready: false }), '#ffffff')
  assert.equal(color({ mapLat: 0 }), '#ffffff')
  assert.equal(color({ mapLat: 0, elder: true }), '#000000')
})

test('disabled and pressed buttons keep the theme colours', () => {
  const app = read('app.wxss')
  assert.match(app, /button\[disabled\]:not\(\[type\]\) \{\s*background: transparent;/)
  assert.match(app, /\.btn\[disabled\]:not\(\[type\]\) \{\s*background: var\(--disabled\)/)
  assert.match(app, /\.button-hover \{[^}]*color: inherit;/)
})

test('the demo has a free car wherever the pickup is chosen, and keeps it for the call', async () => {
  demo.reset()
  const s = demo.load()
  demo.save({ ...s, driver: { ...s.driver, online: true } })
  const far = { latitude: 40.3, longitude: 124.6, name: '远处' }
  local.located(here, false)
  assert.equal((await local.request('availability', { location: far })).available, 1)
  await local.request('create', { requestId: 'r', pickup: far, destination: null })
  // The same phone now opens the driver page, 20 km from the pickup.
  local.located(here, true)
  assert.equal(demo.offers(demo.load()).length, 1)
})
