// Optional native component tests. Test dependencies stay outside the application tree.
// Run after npm run verify. See docs/mini-program-ux.md for setup.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const dependencies = require('node:module').createRequire(path.resolve('.test-build/simulator/index.js'))
const { JSDOM } = dependencies('jsdom'),
  dom = new JSDOM('<body/>', { url: 'http://localhost/', pretendToBeVisual: true })
const win = dom.window
for (const k of [
  'document',
  'Element',
  'HTMLElement',
  'HTMLUnknownElement',
  'Node',
  'NodeList',
  'Text',
  'Event',
  'CustomEvent',
  'MutationObserver',
  'window',
  'localStorage',
  'location',
  'getComputedStyle',
  'XMLHttpRequest',
])
  Object.defineProperty(global, k, { value: win[k], configurable: true, writable: true })
const sim = dependencies('miniprogram-simulate')
const store = new Map(),
  noop = () => {}
let route = ''
Object.assign(global.wx, {
  // A phone standing at the first sample place, with the second one picked on the map.
  getLocation: async () => ({ latitude: 42.90765, longitude: 129.49828 }),
  chooseLocation: async () => ({ latitude: 42.90168, longitude: 129.4964, name: '松涛园 · 东侧路口' }),
  startLocationUpdate: async () => {},
  stopLocationUpdate: noop,
  onLocationChange: noop,
  offLocationChange: noop,
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getSystemInfoSync: () => ({ SDKVersion: '2.30.4' }),
  getAppBaseInfo: () => ({ fontSizeSetting: 16, SDKVersion: '2.30.4' }),
  getWindowInfo: () => ({ windowWidth: 375 }),
  getMenuButtonBoundingClientRect: () => ({ top: 44, height: 32, left: 281 }),
  getStorageSync: (key) => structuredClone(store.get(key)),
  setStorageSync: (k, v) => store.set(k, structuredClone(v)),
  removeStorageSync: (k) => store.delete(k),
  clearStorageSync: () => store.clear(),
  reLaunch: ({ url, success }) => {
    route = url
    success?.()
  },
  navigateTo: ({ url }) => (route = url),
  navigateBack: () => (route = 'back'),
  showActionSheet: async () => ({ tapIndex: 1 }),
  showToast: noop,
  showModal: async (opts) => {
    opts.success?.({ confirm: true })
    return { confirm: true }
  },
  setNavigationBarTitle: noop,
  setNavigationBarColor: noop,
  setBackgroundColor: noop,
  pageScrollTo: noop,
  createInnerAudioContext: () => ({ stop: noop, play: noop, destroy: noop }),
  setKeepScreenOn: noop,
  setInnerAudioOption: noop,
  vibrateShort: noop,
  vibrateLong: noop,
  onNetworkStatusChange: noop,
  offNetworkStatusChange: noop,
})
const rootPath = fs.mkdtempSync(path.resolve('.test-build/simulator/run-'))
// Remove only this run's newly allocated copy, even when a check fails.
process.once('exit', () => fs.rmSync(rootPath, { recursive: true, force: true, maxRetries: 3 }))
fs.cpSync('frontend/miniprogram/miniprogram_npm', rootPath + '/miniprogram_npm', { recursive: true })
for (const n of ['pages', 'services', 'components', 'shared']) {
  fs.cpSync('frontend/miniprogram/' + n, rootPath + '/' + n, { recursive: true })
  fs.cpSync('.test-build/' + n, rootPath + '/' + n, {
    recursive: true,
    filter: (p) => !p.split(path.sep).join('/').endsWith('pages/index'),
  })
}
fs.copyFileSync('.test-build/config.js', rootPath + '/config.js')
// The simulator parses a literal '<' in a text binding as the start of a new tag.
// Reverse the comparison only in its disposable copy of the application form.
const form = path.join(rootPath, 'pages/apply/index.wxml')
fs.writeFileSync(form, fs.readFileSync(form, 'utf8').replaceAll('areaIndex<0', '0>areaIndex'))
global.getApp = () => ({})
global.Page = (def) => {
  const { data, ...methods } = def
  Component({ data, methods })
}
const tick = () => sim.sleep(80),
  ids = {}
async function open(name, args = {}) {
  const file = rootPath + '/pages/' + name + '/index'
  const id = (ids[name] ||= sim.load(file, 'page-' + name, { rootPath, compiler: 'simulate' }))
  const p = sim.render(id)
  p.attach(document.createElement('parent-wrapper'))
  p.instance.onLoad?.(args)
  p.instance.onShow?.()
  await tick()
  console.log('Rendered ' + name)
  return p
}
const close = (p) => {
  p.instance.onHide?.()
  p.instance.onUnload?.()
  p.detach()
}
async function tap(p, q) {
  const target = p.querySelector(q)
  assert.ok(target, q)
  target.dispatchEvent('tap')
  await tick()
}
async function main() {
  // Drive the component with a known festival while keeping booking deadlines on the real clock.
  const calendar = require(rootPath + '/shared/domain/holidays')
  const holidayAt = calendar.holidayAt
  calendar.holidayAt = () => holidayAt(Date.parse('2027-02-06T08:00:00+08:00'))
  let page
  route = '/pages/entry/index'
  async function check(predicate, description) {
    const until = Date.now() + 5000
    while (!predicate(page.data)) {
      assert.ok(Date.now() < until, description + ' timed out')
      await tick()
    }
    return page.data
  }
  await require('./booking-journey.cjs')({
    async screen(name, predicate, state) {
      if (route) {
        const url = new URL(route, 'https://local.test')
        assert.equal(url.pathname, '/pages/' + name + '/index')
        if (page) close(page)
        route = ''
        page = await open(name, Object.fromEntries(url.searchParams))
      }
      const data = await check(predicate, name + ' ' + state)
      if (name === 'passenger' || name === 'driver') {
        const eligible = name === 'passenger' && state === 'idle'
        const art = page.dom.querySelector('holiday-scene [data-id]')
        assert.equal(art?.dataset.id, eligible ? 'spring' : undefined, name + ' ' + state)
      }
      return data
    },
    check,
    async input(i, value) {
      page.querySelectorAll('.auth-input')[i].dispatchEvent('input', { detail: { value } })
      await tick()
    },
    async tap(selector, i = 0, child) {
      if (child) return tap(page.querySelectorAll(selector)[i], child)
      const el = page.querySelectorAll(selector)[i]
      assert.ok(el, selector)
      el.dispatchEvent('tap')
      await tick()
    },
    async destination() {
      await tap(page, '.sheet-more')
      assert.ok(page.data.sheetOpen)
      assert.ok(page.querySelector('.locate'))
      await tap(page, '.emergency')
      const dialog = page.querySelector('.emergency-dialog')
      assert.ok(dialog.querySelector('.sos-warning'))
      assert.match(dialog.dom.textContent, /不会通知平台，也不会拨号/)
      await tap(dialog, '.btn-text')
      assert.equal(page.data.sosOpen, false)
      await tap(page, '.note-link')
      page.querySelector('.note-field .note-input').dispatchEvent('input', { detail: { value: '测试' } })
      await tick()
      assert.match(page.dom.textContent, /2\/40/)
      await tap(page, '.sheet-more')
      await tap(page.querySelectorAll('.address-row')[1], '.pr-button')
      assert.ok(page.data.destination)
    },
  })
  close(page)
  const demo = require(rootPath + '/services/demo')
  const done = await open('passenger')
  assert.equal(done.data.phase, 'idle')
  const categories = Array.from({ length: 20 }, (_, i) => '类'.repeat(18) + String(i + 1).padStart(2, '0'))
  done.instance.setData({ complaintCategories: categories })
  done.instance.openComplaint()
  await tick()
  const choices = done.querySelectorAll('.complaint-categories .previous')
  assert.equal(choices.length, 20)
  for (const i of [0, 19]) {
    choices[i].dispatchEvent('tap')
    await tick()
    assert.equal(done.data.category, categories[i])
  }
  await tap(done, '.complaint-sheet .btn-text')
  assert.equal(done.data.complaining, false)
  // The picker always returns places[1]. Exercise the optional field before moving the pickup there.
  const selected = demo.places[1]
  const address = (index) => done.querySelectorAll('.address-row')[index]
  await tap(address(1), '.pr-button')
  assert.equal(done.data.destination, selected.name)
  await tap(address(1), '.pr-clear')
  assert.equal(done.data.destination, '')
  assert.equal(done.data.pickup, demo.places[0].name)
  await tap(address(0), '.pr-button')
  assert.equal(done.data.pickup, selected.name)
  assert.equal(done.data.mapLat, selected.latitude)
  assert.equal(done.data.mapLng, selected.longitude)
  await tap(done.querySelector('.book'), '.t-button')
  assert.equal(done.data.phase, 'calling')
  assert.match(done.dom.textContent, /2\.5 公里/)
  const order = demo.load().orders[0]
  assert.deepEqual(order.pickup, selected)
  assert.equal(order.destination, null)
  await tap(done.querySelector('.cancel-slider'), '.sc-text')
  assert.equal(done.data.phase, 'closed')
  assert.ok(done.querySelector('.rebook .btn-outline'))
  await tap(done, '.btn-primary')
  assert.equal(done.data.phase, 'calling')
  const state = demo.load()
  state.orders[0].expiresAt = Date.now() - 1
  demo.save(state)
  done.instance.onHide()
  done.instance.onShow()
  await tick()
  assert.equal(done.data.expired, true)
  await tap(done, '.btn-primary')
  assert.equal(done.data.phase, 'calling')
  close(done)
  const profile = await open('account')
  await tap(profile, '.nav-action')
  close(profile)
  // The automatic setting is already dark in the evening. Start from day at any hour.
  store.set('driver-theme', 'light')
  const settings = await open('account', { page: 'settings' })
  await tap(settings, '.holiday-toggle')
  assert.equal(store.get('holiday-off'), true)
  await tap(settings, '.holiday-toggle')
  assert.equal(store.get('holiday-off'), false)
  await tap(settings, '.night-mode')
  assert.equal(settings.data.driverDark, true)
  await tap(settings, '.night-mode')
  assert.equal(settings.data.driverDark, false)
  close(settings)
  const incoming = await open('driver')
  await tap(incoming, '.btn-primary')
  await sim.sleep(1150)
  assert.ok(incoming.data.focusMap.markers.length, 'incoming call shows the pickup on a map')
  await tap(incoming, '.incoming-sos')
  assert.ok(incoming.data.sosOpen)
  await tap(incoming.querySelector('.emergency-dialog'), '.btn-text')
  assert.ok(incoming.data.focus)
  await tap(incoming.querySelector('.incoming'), '.ct-grab')
  assert.equal(incoming.data.phase, 'enRoute')
  await tap(incoming, '.btn-danger')
  const driverDialog = incoming.querySelector('.emergency-dialog')
  assert.ok(driverDialog.querySelector('.sos-warning'))
  await tap(driverDialog, '.btn-text')
  assert.equal(incoming.data.sosOpen, false)
  await tap(incoming, '.cancel-request')
  const reasons = incoming.querySelector('.reason-sheet')
  await tap(reasons, '.btn-danger')
  assert.ok(incoming.data.sosOpen)
  await tap(incoming.querySelector('.emergency-dialog'), '.btn-text')
  assert.ok(incoming.data.sheet)
  // A breakdown redispatches the trip. Choose a reason that actually ends it.
  const cancel = reasons
    .querySelectorAll('.as-option')
    .find((option) => option.dom.textContent.includes('乘客要求取消'))
  assert.ok(cancel)
  cancel.dispatchEvent('tap')
  await tick()
  assert.equal(incoming.data.phase, 'enRoute')
  await tap(reasons, '.as-confirm')
  assert.equal(incoming.data.phase, 'listening')
  assert.equal(demo.load().orders[0].status, 'cancelled')
  close(incoming)
  const api = require(rootPath + '/services/api')
  const request = api.request
  let review = ''
  api.request = async (action, params) => {
    const result = await request(action, params)
    if (action === 'login' && review !== 'approved')
      return {
        ...result,
        driver: null,
        application: review ? { status: review, reason: '请核对车牌' } : null,
      }
    return result
  }
  const application = await open('apply')
  await tap(application, '.btn-primary')
  assert.equal(application.data.field, 'name')
  const { photoKinds, datedKinds } = require(rootPath + '/shared/domain/documents')
  application.setData({
    name: '王师傅',
    plate: '吉H12345',
    model: '大众捷达',
    photos: Object.fromEntries(photoKinds.map((kind) => [kind, 'wxfile://fixture-' + kind + '.jpg'])),
    expiry: Object.fromEntries(datedKinds.map((kind) => [kind, '2099-12-31'])),
  })
  await tap(application, '.btn-primary')
  assert.equal(application.data.status, 'pending')
  review = 'rejected'
  await tap(application, '.btn-outline')
  assert.match(application.dom.textContent, /请核对车牌/)
  await tap(application, '.btn-primary')
  assert.equal(application.data.status, 'pending')
  review = 'approved'
  await tap(application, '.btn-outline')
  assert.equal(application.data.status, 'approved')
  close(application)
  console.log(
    'PASS: SMS, rider, driver, arrival, boarding, history, cancellation, expiry, retry and simulated application review',
  )
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error(e)
    process.exit(1)
  },
)
