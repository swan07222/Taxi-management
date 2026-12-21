// Drive the same registered Page methods and local adapter as the simulator.
const test = require('node:test')
const assert = require('node:assert/strict')
const storage = new Map()
let navigation = '',
  registered,
  noise = 0
const noop = () => {}
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getStorageSync: (key) => structuredClone(storage.get(key)),
  setStorageSync: (key, v) => storage.set(key, structuredClone(v)),
  removeStorageSync: (key) => storage.delete(key),
  clearStorageSync: () => storage.clear(),
  reLaunch: ({ url, success }) => {
    navigation = url
    success?.()
  },
  navigateTo: ({ url }) => {
    navigation = url
  },
  navigateBack: () => {
    navigation = 'back'
  },
  showActionSheet: async () => ({ tapIndex: 1 }),
  showToast: noop,
  showLoading: noop,
  hideLoading: noop,
  setKeepScreenOn: noop,
  setInnerAudioOption: noop,
  vibrateLong: () => noise++,
  createInnerAudioContext: () => ({ stop: noop, play: noop, destroy: noop }),
  showModal: async (opts) => {
    opts.success?.({ confirm: true })
    return { confirm: true }
  },
  setNavigationBarTitle: noop,
  setNavigationBarColor: noop,
  setBackgroundColor: noop,
  pageScrollTo: noop,
}
global.Page = (def) => {
  registered = def
}
const api = require('../.test-build/services/api')
const demo = require('../.test-build/services/demo')
const { PassengerController } = require('../.test-build/pages/passenger/controller')
const { DriverController } = require('../.test-build/pages/driver/controller')
const { setRole } = require('../.test-build/services/session')
const { reasons } = require('../.test-build/shared/domain/dispatch')
const original = api.request
function page(name) {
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
const wait = () => new Promise((resolve) => setImmediate(resolve))
function actor(Controller) {
  const data = {}
  const c = new Controller({
    render: (patch) => Object.assign(data, patch),
    leave: (url) => {
      navigation = url
    },
  })
  return { c, data }
}
test.beforeEach(() => {
  storage.clear()
  demo.reset()
  api.request = original
  noise = 0
  navigation = ''
})
test.afterEach(() => {
  api.request = original
})
const verify = () => original('bindPhone', { phone: '13800138000', code: '123456' })
test('a fresh preview turns off the persistent debug overlay', (t) => {
  const switches = []
  global.App = (app) => app.onLaunch()
  wx.setEnableDebug = ({ enableDebug }) => switches.push(enableDebug)
  t.after(() => {
    delete global.App
    delete wx.setEnableDebug
  })
  require('../.test-build/app')
  assert.deepEqual(switches, [false])
})
test('the demo picker labels pickup and destination separately and a note survives collapse', async (t) => {
  await verify()
  const labels = []
  t.mock.method(wx, 'showActionSheet', async ({ alertText }) => {
    labels.push(alertText)
    return { tapIndex: labels.length }
  })
  const p = page('passenger')
  p.onLoad()
  t.after(() => p.onUnload())
  p.onShow()
  await wait()
  for (const kind of ['pickup', 'destination']) {
    p.choose({ detail: { kind } })
    await wait()
  }
  assert.deepEqual(labels, ['选择上车地点', '选择目的地'])
  p.toggleSheet()
  p.openNote()
  p.noteInput({ detail: { value: '在路口等' } })
  p.toggleSheet()
  assert.equal(p.data.noted, true)
  p.toggleSheet()
  assert.equal(p.data.note, '在路口等')
  assert.equal(p.data.note.length, 4)
  p.home()
  assert.equal(p.data.note, '')
})
test('pickup chosen before sign-in survives SMS binding and appears on the passenger map', async () => {
  const entry = page('entry')
  entry.onLoad()
  entry.onShow()
  await wait()
  await entry.selectPickup()
  assert.equal(entry.data.chosenPickup, demo.places[1].name)
  entry.setData({ phone: '13800138000', code: '123456', agreed: true })
  await entry.bind()
  const { c, data } = actor(PassengerController)
  try {
    await c.show()
    assert.equal(data.pickup, demo.places[1].name)
    assert.equal(data.mapLat, demo.places[1].latitude)
    assert.equal(data.phase, 'idle')
  } finally {
    c.hide()
    entry.onUnload()
  }
})
test('login preserves an SMS form across the agreement and requires consent', async () => {
  const p = page('entry')
  try {
    p.onLoad()
    p.onShow()
    await wait()
    assert.equal(p.data.view, 'bind')
    await p.send()
    assert.equal(p.data.invalid, 'phone')
    p.setData({ phone: '13800138000', code: '123456' })
    await p.send()
    assert.match(p.data.error, /同意/)
    p.toggleAgree()
    await p.send()
    p.read({ currentTarget: { dataset: { page: 'service' } } })
    p.onShow()
    assert.equal(p.data.view, 'bind')
    assert.equal(p.data.wait, 60)
    p.toggleAgree()
    await p.bind()
    assert.match(p.data.error, /同意/)
    p.toggleAgree()
    await p.bind()
    assert.equal(navigation, '/pages/passenger/index')
  } finally {
    p.onUnload()
  }
})
test('a returning user can renew consent without another text message', async () => {
  const p = page('entry')
  let renewed = false
  api.request = async (action, input) => {
    if (action === 'login') return { verified: renewed, needsConsent: !renewed, driver: null }
    assert.equal(action, 'acceptTerms')
    assert.equal(input.agreed, true)
    renewed = true
    return {}
  }
  p.onLoad()
  await p.start()
  assert.equal(p.data.renewal, true)
  await p.bind()
  assert.equal(renewed, false)
  p.toggleAgree()
  await p.bind()
  assert.equal(navigation, '/pages/passenger/index')
  p.onUnload()
})
test('driver listening resumes after a failed initial location report', async () => {
  await verify()
  setRole('driver')
  const { c, data } = actor(DriverController)
  let recover
  c.tracker.start = async (_, reported) => {
    recover = reported
    throw Error('定位失败')
  }
  try {
    await c.show()
    await c.duty()
    assert.equal(data.locationOff, true)
    recover(demo.load().driver.place)
    assert.equal(data.locationOff, false)
    assert.equal(data.phase, 'listening')
    c.leave()
    const point = c.current
    recover({ ...point, latitude: 0 })
    assert.equal(c.current, point)
  } finally {
    c.close()
  }
})
test('demo booking, alert, role switching, driver contact, arrival, boarding and history detail', async () => {
  await verify()
  const p = actor(PassengerController),
    d = actor(DriverController)
  try {
    await p.c.show()
    await p.c.refresh()
    assert.equal(p.data.available, 0)
    await p.c.search('destination')
    await Promise.all([1, 2].map(() => p.c.actions.run(() => p.c.call(), assert.fail)))
    assert.equal(demo.load().orders.length, 1)
    assert.equal(p.data.phase, 'calling')
    p.c.hide()
    setRole('driver')
    await d.c.show()
    assert.equal(d.data.phase, 'offline')
    await d.c.duty()
    await d.c.refresh()
    assert.equal(d.data.focus.pickup, demo.places[0].name)
    assert.equal(d.data.focus.destination, demo.places[1].name)
    assert.equal(noise, 1)
    d.c.dismiss()
    assert.equal(d.data.focus, null)
    await d.c.accept(d.data.offers[0].id)
    assert.equal(d.data.phase, 'enRoute')
    assert.ok(d.data.phone)
    d.c.leave()
    setRole('passenger')
    await p.c.show()
    assert.equal(p.data.plate, demo.load().driver.plate)
    assert.equal(p.data.phase, 'matched')
    p.c.hide()
    setRole('driver')
    await d.c.show()
    await d.c.advance('arrive')
    assert.equal(d.data.phase, 'waiting')
    d.c.leave()
    setRole('passenger')
    await p.c.show()
    assert.equal(p.data.phase, 'arrived')
    p.c.hide()
    setRole('driver')
    await d.c.show()
    await d.c.advance('board')
    assert.equal(d.data.phase, 'riding')
    assert.ok(d.data.trip, 'the trip is metered from boarding')
    d.c.leave()
    setRole('passenger')
    await p.c.show()
    assert.equal(p.data.phase, 'riding')
    p.c.hide()
    setRole('driver')
    await d.c.show()
    await d.c.advance('complete', [{ amount: 500, reason: '停车费' }])
    assert.equal(d.data.phase, 'listening')
    assert.ok(d.data.showReceipt)
    assert.ok(d.data.summary.lines.some((l) => l.label.includes('停车费')))
    await d.c.duty()
    setRole('passenger')
    await p.c.show()
    assert.equal(p.data.phase, 'done')
    assert.equal(d.data.summary.fare, p.data.trip.fare)
    assert.ok(
      p.data.trip.lines.some((l) => l.label.includes('停车费')),
      'the fare shows the driver extra',
    )
    await p.c.rate(5, ['准时到达'], '')
    assert.equal(p.data.rated, true)
    await p.c.complain('绕路', '司机绕路了两公里')
    assert.equal(p.data.complained, true)
    const account = page('account')
    account.onLoad({ page: 'history' })
    await account.load()
    const item = account.data.items[0]
    assert.equal(item.name, demo.places[0].name)
    const details = page('account')
    details.onLoad({ page: 'detail', id: item.id })
    await details.load()
    assert.equal(details.data.detail.status, 'completed')
    p.c.home()
    await wait()
    assert.equal(p.data.phase, 'idle')
  } finally {
    p.c.hide()
    d.c.close()
  }
})
test('expiry requires manual rebooking and driver cancellation requires a valid reason', async () => {
  await verify()
  const p = actor(PassengerController),
    d = actor(DriverController)
  try {
    await p.c.show()
    await p.c.call()
    const state = demo.load()
    state.orders[0].expiresAt = Date.now() - 1
    demo.save(state)
    await p.c.refresh()
    assert.equal(p.data.expired, true)
    assert.equal(demo.load().orders.length, 1)
    await p.c.again()
    assert.equal(demo.load().orders.length, 2)
    await p.c.cancel()
    assert.equal(p.data.phase, 'closed')
    await p.c.again()
    p.c.hide()
    setRole('driver')
    await d.c.show()
    await d.c.duty()
    await d.c.refresh()
    await d.c.accept(d.data.focus.id)
    await assert.rejects(d.c.cancel(''))
    await d.c.cancel(reasons[1])
    setRole('passenger')
    await p.c.show()
    assert.equal(p.data.reason, reasons[1])
  } finally {
    p.c.hide()
    d.c.close()
  }
})
test('stale location response cannot replace a searched pickup and permission failure has a manual path', async () => {
  await verify()
  const p = actor(PassengerController)
  const loc = require('../.test-build/services/location')
  const saved = loc.position
  try {
    loc.position = async () => {
      throw Error('permission')
    }
    await p.c.show()
    assert.equal(p.data.locationOff, true)
    let release
    loc.position = () =>
      new Promise((done) => {
        release = done
      })
    const attempt = p.c.locate()
    await p.c.search('pickup')
    release(demo.places[0])
    await attempt
    assert.equal(p.data.pickup, demo.places[1].name)
    assert.equal(p.data.locationOff, false)
  } finally {
    loc.position = saved
    p.c.hide()
  }
})
test('lost order detail response keeps submitted ticket and recovers without creating another call', async () => {
  await verify()
  const p = actor(PassengerController)
  try {
    await p.c.show()
    api.request = async (action, input) => {
      if (action === 'get') throw new api.ApiError('网络异常', 'NETWORK')
      return original(action, input)
    }
    await p.c.actions.run(() => p.c.call(), p.c.failed)
    assert.equal(p.data.phase, 'calling')
    // The booking exists: a lost follow-up read is left to the poller, not shown as a failure.
    assert.equal(p.data.connection, '')
    api.request = original
    await p.c.refresh()
    assert.equal(p.data.connection, '')
    assert.equal(demo.load().orders.length, 1)
  } finally {
    p.c.hide()
  }
})
test('driver application validates locally, handles rejection, resubmits and displays approval', async () => {
  await verify()
  const app = page('apply')
  const session = await original('login', {})
  let status = null
  api.request = async (action, input) =>
    action === 'login'
      ? {
          ...session,
          driver: status === 'approved' ? session.driver : null,
          application: status ? { status, reason: '请核对车辆型号' } : null,
        }
      : original(action, input)
  await app.refresh()
  assert.equal(app.data.status, '')
  await app.submit()
  assert.equal(app.data.field, 'name')
  app.setData({ name: '王师傅', plate: 'bad', model: '大众捷达' })
  await app.submit()
  assert.equal(app.data.field, 'plate')
  app.setData({ plate: '吉h 12345' })
  await app.submit()
  assert.equal(app.data.field, 'idCard')
  const year = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
  for (const kind of ['idCard', 'license', 'vehicleLicense', 'vehiclePhoto', 'face'])
    app.photo({ detail: { kind, path: 'wxfile://tmp/' + kind + '.jpg' } })
  await app.submit()
  assert.equal(app.data.field, 'license')
  for (const kind of ['license', 'vehicleLicense', 'permit', 'insurance'])
    app.date({ detail: { kind, value: year } })
  await app.submit()
  assert.equal(app.data.plate, '吉H12345')
  assert.equal(app.data.status, 'pending')
  status = 'rejected'
  await app.refresh()
  assert.equal(app.data.reason, '请核对车辆型号')
  app.setData({ model: '大众速腾' })
  await app.submit()
  assert.equal(app.data.status, 'pending')
  status = 'approved'
  await app.refresh()
  assert.equal(app.data.status, 'approved')
})
test('simulated SOS never dials and a failed history request is retryable', async () => {
  await verify()
  const { emergency, alertStaff } = require('../.test-build/services/device')
  const sent = []
  const toast = wx.showToast
  let notice = ''
  wx.showToast = ({ title }) => (notice = title)
  try {
    await emergency(async () => {
      sent.push('sos')
      return true
    }, 'call')
    assert.deepEqual(sent, ['sos'])
    assert.equal(notice, '演示模式，未通知平台或拨号')
    await emergency(async () => sent.push('sos'), 'cancel')
    assert.deepEqual(sent, ['sos'])
    // A failing alert is tried three times, then the user is told to dial 110 directly.
    let tries = 0
    const failing = async () => {
      tries++
      throw new Error('offline')
    }
    assert.equal(await alertStaff(failing, [0, 0]), false)
    assert.equal(tries, 3)
  } finally {
    wx.showToast = toast
  }
  const p = page('account')
  p.onLoad({ page: 'history' })
  api.request = async (action, input) => {
    if (action === 'history') throw Error('读取失败')
    return original(action, input)
  }
  await p.load()
  assert.ok(p.data.error)
  assert.equal(p.data.items.length, 0)
  api.request = original
  await p.history()
  assert.equal(p.data.error, '')
})
test('new calls expire from the driver screen even when the watch is quiet', async () => {
  await verify()
  const d = actor(DriverController),
    p = actor(PassengerController)
  try {
    await p.c.show()
    await p.c.call()
    p.c.hide()
    setRole('driver')
    await d.c.show()
    await d.c.duty()
    await d.c.refresh()
    assert.ok(d.data.focus)
    d.c.offers[0].expiresAt = Date.now() - 5
    d.c.tick()
    assert.equal(d.data.focus, null)
    assert.deepEqual(d.data.offers, [])
  } finally {
    p.c.hide()
    d.c.close()
  }
})
test('a losing driver sees a clear notice and no active pickup', async () => {
  await verify()
  setRole('driver')
  const d = actor(DriverController),
    show = wx.showToast
  let notice = ''
  wx.showToast = ({ title }) => (notice = title)
  try {
    await d.c.show()
    await d.c.duty()
    api.request = async (action, input) => {
      if (action === 'accept') throw new api.ApiError('冲突', 'ORDER_TAKEN')
      return original(action, input)
    }
    await d.c.actions.run(() => d.c.accept('taken'), d.c.failed)
    assert.match(notice, /其他司机/)
    assert.equal(d.data.phase, 'listening')
    assert.equal(d.data.busy, false)
  } finally {
    d.c.close()
    wx.showToast = show
  }
})
test('foreground driver can recover from a denied location without going on duty', async () => {
  await verify()
  setRole('driver')
  const d = actor(DriverController),
    loc = require('../.test-build/services/location'),
    saved = loc.position
  try {
    await d.c.show()
    loc.position = async () => {
      throw Error('permission')
    }
    await d.c.duty()
    assert.equal(d.data.locationOff, true)
    assert.equal(d.data.phase, 'offline')
    loc.position = saved
    await d.c.duty()
    assert.equal(d.data.locationOff, false)
    assert.equal(d.data.phase, 'listening')
  } finally {
    loc.position = saved
    d.c.close()
  }
})

test('an SMS reply after unload cannot start a new countdown', async (t) => {
  const pending = Promise.withResolvers()
  api.request = () => pending.promise
  const interval = t.mock.method(global, 'setInterval', () => 0)
  const entry = page('entry')
  entry.onLoad()
  entry.setData({ phone: '13800138000', agreed: true })
  const sending = entry.send()
  entry.onUnload()
  pending.resolve({ resendAfter: 60 })
  await sending
  assert.equal(interval.mock.callCount(), 0)
  assert.equal(entry.data.wait, 0)
})
test('passenger profile saves a display name and rejects phone numbers before sending', async () => {
  await verify()
  const personal = page('account')
  personal.onLoad({ page: 'personal' })
  await personal.load()
  personal.changeNickname({ detail: { value: '  李女士  ' } })
  await personal.saveNickname()
  assert.equal((await original('login', {})).nickname, '李女士')
  personal.changeNickname({ detail: { value: '电话13812345678' } })
  await personal.saveNickname()
  assert.match(personal.data.error, /手机号/)
  assert.equal((await original('login', {})).nickname, '李女士')
})
test('driver records select the driver side of history without affecting passenger history', async () => {
  await verify()
  const requests = []
  api.request = async (action, input) => {
    if (action === 'history') {
      requests.push(input)
      return []
    }
    return original(action, input)
  }
  for (const section of ['jobs', 'history']) {
    const user = page('account')
    user.onLoad({ page: section })
    await user.load()
  }
  assert.deepEqual(requests, [{ driver: true }, {}])
})
