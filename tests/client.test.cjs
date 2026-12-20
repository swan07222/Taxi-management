const test = require('node:test')
const assert = require('node:assert/strict')
const { config } = require('../.test-build/config')
config.environment = 'test'
config.realtimeUrl = 'wss://taxi.invalid/live'
config.templateId = 'template'
const calls = []
const location = { latitude: 42, longitude: 129 }
const session = {
  uid: 'real-test-identity',
  verified: true,
  blocked: false,
  driver: null,
  application: null,
  phone: '138****0000',
  passengerOrder: '',
  driverOrder: '',
  radius: 2500,
}
let active,
  listener,
  closed = 0
const timer = global.setInterval
global.wx = {
  getStorageSync: () => false,
  setStorageSync: () => {},
  removeStorageSync: () => {},
  requirePrivacyAuthorize: async () => {},
  getLocation: async () => location,
  requestSubscribeMessage: ({ fail }) => {
    calls.push('prompt')
    fail()
  },
  cloud: {
    callFunction: async ({ data }) => {
      const { action } = data
      calls.push(action)
      let response = {}
      if (action === 'login') response = session
      if (action === 'reverse') response = { address: '取车点' }
      if (action === 'availability') response = { available: 2 }
      if (action === 'create') {
        assert.equal(data.subscribed, false)
        assert.equal(data.pickup.name, '取车点')
        active = {
          id: 'order',
          status: 'pending',
          createdAt: Date.now(),
          expiresAt: Date.now() + 300000,
          pickup: data.pickup,
          destination: null,
        }
      }
      if (['get', 'create'].includes(action)) response = active
      return { result: { ok: true, realtime: 'ticket', data: response, serverTime: Date.now() } }
    },
  },
  connectSocket: ({ header }) => {
    assert.equal(header.Authorization, 'Bearer ticket')
    listener = {}
    return {
      onOpen: () => {},
      onClose: () => {},
      onError: () => {},
      onMessage: (f) => {
        listener.onChange = () => f({ data: 'change' })
      },
      close: () => closed++,
    }
  },
}
const { PassengerController, phaseOf } = require('../.test-build/pages/passenger/controller')
const { homeFor } = require('../.test-build/services/session')
test('passenger phases follow the order status', () => {
  assert.equal(phaseOf(null), 'idle')
  assert.deepEqual(
    ['pending', 'accepted', 'arrived', 'completed', 'cancelled', 'expired'].map((status) =>
      phaseOf({ status }),
    ),
    ['calling', 'matched', 'arrived', 'done', 'closed', 'closed'],
  )
})
test('login routes unverified users to binding and keeps drivers with work on the driver side', () => {
  assert.equal(homeFor({ verified: false }), '/pages/entry/index')
  assert.equal(homeFor({ verified: true, driver: null }), '/pages/passenger/index')
  assert.equal(homeFor({ verified: true, driver: { online: true } }), '/pages/driver/index')
  assert.equal(
    homeFor({ verified: true, driver: { online: false }, driverOrder: 'o' }),
    '/pages/driver/index',
  )
})
test('passenger picks up the map point, calls after subscription refusal, watches only own order and stops on hide', async () => {
  const view = {}
  const left = []
  const c = new PassengerController({
    render: (data) => Object.assign(view, data),
    leave: (u) => left.push(u),
  })
  try {
    await c.show()
    assert.equal(view.pickup, '取车点')
    assert.equal(view.mapLat, 42)
    await c['refresh']()
    assert.equal(view.available, 2)
    await c.call()
    assert.deepEqual(calls.slice(-3), ['prompt', 'create', 'get'])
    await c['refresh']()
    assert.equal(view.phase, 'calling')
    active = {
      ...active,
      status: 'accepted',
      driver: { name: '师傅', phone: 'test', plate: '吉H12345', model: '捷达', location },
    }
    listener.onChange()
    await c['refresh']()
    assert.equal(view.phase, 'matched')
    assert.equal(view.plate, '吉H12345')
    assert.equal(view.step, 0)
    assert.equal(closed, 0)
    active = { ...active, status: 'arrived' }
    listener.onChange()
    await c.refresh()
    assert.equal(view.phase, 'arrived')
    active = { ...active, status: 'completed' }
    listener.onChange()
    await c.refresh()
    assert.equal(view.phase, 'done')
    assert.equal(closed, 1)
    c.hide()
    const count = calls.length
    await new Promise((r) => setTimeout(r, 1300))
    assert.equal(calls.length, count)
    assert.deepEqual(left, [])
  } finally {
    c.hide()
    global.setInterval = timer
  }
})
test('matched view reports measured distance without inferred arrival or delivery claims', () => {
  const { present } = require('../.test-build/pages/passenger/view')
  const pickup = { ...location, name: '南门' }
  const view = present({
    phase: 'matched',
    order: { driver: { location } },
    pickup,
    session,
    available: 4,
    recent: [],
  })
  assert.equal(view.away, '0 米')
  assert.ok(!('eta' in view) && !('notified' in view))
})
test('map framing leaves room around both icons without moving either marker', () => {
  const { present } = require('../.test-build/pages/passenger/view')
  const pickup = { latitude: 42.9, longitude: 129.5, name: '南门' }
  for (const car of [pickup, { latitude: 42.9015, longitude: 129.495 }]) {
    const { points, markers } = present({
      phase: 'matched',
      order: { pickup, driver: { location: car } },
      session,
      recent: [],
    })
    for (const axis of ['latitude', 'longitude']) {
      assert.deepEqual(
        markers.map((m) => m[axis]),
        [pickup[axis], car[axis]],
      )
      assert.ok(markers.every((m) => points[0][axis] < m[axis] && m[axis] < points[1][axis]))
    }
  }
})
test('ended trips no longer frame or show the old taxi', () => {
  const { present } = require('../.test-build/pages/passenger/view')
  for (const phase of ['done', 'closed']) {
    const { points, markers } = present({
      phase,
      order: { pickup: location, driver: { location } },
      session,
      recent: [],
    })
    assert.deepEqual(points, [])
    assert.deepEqual(
      markers.map((m) => m.id),
      [1],
    )
  }
})
test('phone check accepts 11-digit mobiles and the shared test number only', () => {
  const { validPhone } = require('../.test-build/services/dispatch')
  for (const ok of ['13800138000', '1234567890']) assert.equal(validPhone(ok), true, ok)
  for (const bad of ['', '123456789', '23800138000', '138001380001', '+8613800138000'])
    assert.equal(validPhone(bad), false, bad)
})
test('repaints send only changed fields', () => {
  const { changes } = require('../.test-build/services/task')
  const shown = { note: '3 秒前更新', offers: [{ id: 'a' }], phase: 'listening' }
  assert.deepEqual(changes(shown, { note: '4 秒前更新', offers: [{ id: 'a' }], phase: 'listening' }), {
    note: '4 秒前更新',
  })
  assert.deepEqual(changes(shown, { ...shown }), {})
})
test('a fresh demo login lands on the passenger page, not on duty', () => {
  const { load } = require('../.test-build/services/demo')
  const { homeFor } = require('../.test-build/services/session')
  const state = load()
  assert.equal(state.driver.online, false)
  assert.equal(
    homeFor({ verified: true, driver: state.driver, driverOrder: '', passengerOrder: '' }),
    '/pages/passenger/index',
  )
})
test('a refused navigation after login becomes a readable error', async () => {
  const { goHome } = require('../.test-build/services/session')
  global.wx.reLaunch = ({ fail }) => fail({ errMsg: 'reLaunch:fail timeout' })
  await assert.rejects(goHome({ verified: true, driver: null }), /页面打开失败/)
  global.wx.reLaunch = ({ success }) => success()
  await goHome({ verified: true, driver: null })
  delete global.wx.reLaunch
})
test('page styles never collide with component class names (components share page styles)', () => {
  const fs = require('node:fs'),
    path = require('node:path')
  const classes = (f) => {
    const s = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const out = new Set()
    for (const [, sel] of s.matchAll(/([^{}]+)\{/g)) {
      if (/^\s*(@|from|to|\d+%)/.test(sel)) continue
      for (const [, c] of sel.matchAll(/\.([a-zA-Z][\w-]*)/g)) out.add(c)
    }
    return out
  }
  const dir = (d) =>
    fs
      .readdirSync(d)
      .map((n) => path.join(d, n, 'index.wxss'))
      .filter(fs.existsSync)
  for (const p of dir('miniprogram/pages'))
    for (const c of dir('miniprogram/components')) {
      const pc = classes(p)
      const hit = [...classes(c)].filter((x) => pc.has(x))
      assert.deepEqual(hit, [], p + ' vs ' + c)
    }
})
test('every icon the screens use is bundled', () => {
  const fs = require('node:fs'),
    path = require('node:path')
  const { names, src } = require('../.test-build/components/app-icon/glyphs')
  const { files } = require('../scripts/icons.cjs')
  // the shipped files match glyphs.ts (regenerate with node scripts/icons.cjs)
  for (const [f, body] of Object.entries(files()))
    assert.equal(fs.readFileSync('miniprogram/assets/icons/' + f, 'utf8'), body, f + ' is stale')
  const glyph = (n) => src(n, 'var(--ink-3)', false)
  for (const d of ['miniprogram/pages', 'miniprogram/components'])
    for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n, 'index.wxml')
      if (!fs.existsSync(f)) continue
      for (const [, expr] of fs.readFileSync(f, 'utf8').matchAll(/<app-icon[^>]*name="([^"]+)"/g)) {
        // static names, or every quoted name inside a {{ }} expression
        const list = expr.includes('{{') ? [...expr.matchAll(/'([^']+)'/g)].map((m) => m[1]) : [expr]
        for (const name of list)
          assert.ok(names.includes(name) && fs.existsSync('miniprogram' + glyph(name)), f + ': ' + name)
      }
    }
  assert.equal(glyph('missing'), '')
})
