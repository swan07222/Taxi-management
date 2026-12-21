// Regressions from the second review of sign-in, account, application, profile, help, scores,
// shared trips and shared components, driven with a fake wx against the compiled pages.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { config } = require('../.test-build/config')
config.environment = 'test'
const api = require('../.test-build/services/api')
const session = require('../.test-build/services/session')
const root = path.join(__dirname, '..', 'frontend', 'miniprogram')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const noop = () => {}
const flush = () => new Promise((resolve) => setImmediate(resolve))
let registered, storage, launched, privacyHandler
global.Page = (def) => {
  registered = def
}
global.getCurrentPages = () => []
test.beforeEach(() => {
  storage = new Map()
  launched = []
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '' } }),
    getStorageSync: (key) => storage.get(key) ?? '',
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
    clearStorageSync: () => storage.clear(),
    requirePrivacyAuthorize: async () => {},
    onNeedPrivacyAuthorization: (handler) => {
      privacyHandler = handler
    },
    reLaunch: (options) => launched.push(options.url),
    navigateTo: (options) => launched.push('push:' + options.url),
    navigateBack: noop,
    showToast: noop,
    showModal: async () => ({ confirm: true }),
    setNavigationBarTitle: noop,
    pageScrollTo: noop,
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
const signedIn = (extra = {}) => ({
  uid: 'u',
  verified: true,
  blocked: false,
  phone: '138****0000',
  driver: null,
  driverOrder: '',
  passengerOrder: '',
  application: null,
  radius: 2500,
  ...extra,
})
const driver = (extra = {}) => ({ name: '王师傅', plate: '吉H12345', online: false, count: 0, ...extra })

test('the debug switch is only touched in development builds', (t) => {
  const switches = []
  global.App = (app) => app.onLaunch()
  t.after(() => delete global.App)
  wx.setEnableDebug = ({ enableDebug }) => switches.push(enableDebug)
  wx.cloud = { init: noop }
  for (const envVersion of ['release', 'trial', 'develop']) {
    wx.getAccountInfoSync = () => ({ miniProgram: { envVersion } })
    delete require.cache[require.resolve('../.test-build/app')]
    require('../.test-build/app')
  }
  assert.deepEqual(switches, [false])
})

test('a resend refusal starts the countdown it names', async (t) => {
  const entry = open('entry')
  const { resendWait } = require('../.test-build/pages/entry/index')
  assert.equal(resendWait(new api.ApiError('请 42 秒后再获取验证码', 'RATE_LIMITED')), 42)
  assert.equal(resendWait(new api.ApiError('今日获取验证码次数已达上限', 'RATE_LIMITED')), 0)
  assert.equal(resendWait(new api.ApiError('请 42 秒后再获取验证码', 'INVALID')), 0)
  t.mock.method(global, 'setInterval', () => 0)
  t.mock.method(api, 'request', async () => {
    throw new api.ApiError('请 42 秒后再获取验证码', 'RATE_LIMITED')
  })
  entry.onLoad()
  t.after(() => entry.onUnload())
  entry.setData({ phone: '13800138000', agreed: true })
  await entry.send()
  assert.equal(entry.data.wait, 42)
  assert.match(entry.data.error, /42 秒/)
})

test('a privacy prompt raised from the SMS form returns to it, and sign-in reopens when it is gone', () => {
  const entry = open('entry')
  entry.onLoad()
  entry.setData({ view: 'bind', phone: '13800138000' })
  const answers = []
  privacyHandler((answer) => answers.push(answer.event))
  assert.equal(entry.data.view, 'privacy')
  entry.agree()
  assert.equal(entry.data.view, 'bind')
  privacyHandler((answer) => answers.push(answer.event))
  entry.decline()
  assert.equal(entry.data.view, 'bind')
  assert.match(entry.data.error, /隐私/)
  assert.equal(entry.data.phone, '13800138000')
  // The prompt on the splash screen still waits for sign-in to finish.
  entry.setData({ view: 'loading' })
  privacyHandler((answer) => answers.push(answer.event))
  entry.agree()
  assert.equal(entry.data.view, 'loading')
  entry.onUnload()
  // No sign-in page to answer on: decline this call and reopen sign-in once.
  privacyHandler((answer) => answers.push(answer.event))
  privacyHandler((answer) => answers.push(answer.event))
  assert.deepEqual(answers, ['agree', 'disagree', 'agree', 'disagree', 'disagree'])
  assert.deepEqual(launched, ['/pages/entry/index'])
})

test('nicknames refuse phone numbers in any width or spacing, and times read the same everywhere', async (t) => {
  const page = open('account')
  const { phoneLike, stamp } = require('../.test-build/pages/account/index')
  for (const name of ['电话13812345678', '１３８１２３４５６７８', '138 1234 5678', '138-1234-5678'])
    assert.ok(phoneLike(name), name)
  for (const name of ['李女士', '2号楼', 'A 1 2']) assert.equal(phoneLike(name), false, name)
  assert.equal(stamp(Date.UTC(2026, 11, 21, 1, 5)), '2026-12-21 09:05')
  const sent = []
  t.mock.method(api, 'request', async (action) => {
    sent.push(action)
    return {}
  })
  page.changeNickname({ detail: { value: '１３８ １２３４ ５６７８' } })
  await page.saveNickname()
  assert.match(page.data.error, /称呼.*手机号/)
  assert.deepEqual(sent, [])
})

test('the account hub hides the application for a stopped driver and copes with a missing trip', async (t) => {
  let login = signedIn({ application: { status: 'disabled', reason: '' } })
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return login
    if (action === 'get') return null
    throw Error('unexpected ' + action)
  })
  const hub = open('account')
  hub.onLoad({})
  await hub.load()
  assert.equal(hub.data.canApply, false)
  login = signedIn()
  await hub.load()
  assert.equal(hub.data.canApply, true)
  assert.equal(hub.data.version, '体验版')
  const detail = open('account')
  detail.onLoad({ page: 'detail', id: 'gone' })
  await detail.load()
  assert.equal(detail.data.ready, false)
  assert.equal(detail.data.error, '未找到这次行程')
  const wxml = read('pages/account/index.wxml')
  assert.match(wxml, /暂无接单记录/)
  assert.match(wxml, /¥\{\{fareTotal\}\}/)
  assert.doesNotMatch(wxml, / 元</)
  assert.doesNotMatch(read('pages/account/index.ts'), /toLocaleString|为你|\bSOS\b|地图上的/)
})

test('signing out works offline from the last session but still refuses during a trip', async (t) => {
  let online = true
  let login = signedIn()
  t.mock.method(api, 'request', async (action) => {
    if (!online) throw new api.ApiError('网络异常', 'NETWORK')
    if (action === 'login') return login
    return {}
  })
  await session.signIn()
  online = false
  const page = open('account')
  await page.logout()
  assert.deepEqual(launched, ['/pages/entry/index'])
  assert.equal(storage.get('signedOut'), true)
  online = true
  login = signedIn({ passengerOrder: 'o1' })
  await session.signIn()
  online = false
  launched.length = 0
  await page.logout()
  assert.deepEqual(launched, [])
})

test('a stopped driver is sent to customer service instead of filling the application', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action) => {
    sent.push(action)
    if (action === 'login') return signedIn()
    if (action === 'application') return { status: 'disabled', areas: [], photos: {}, expiry: {} }
    throw Error('unexpected ' + action)
  })
  const page = open('apply')
  page.onLoad()
  await page.refresh()
  assert.equal(page.data.status, 'disabled')
  await page.submit()
  assert.deepEqual(sent, ['login', 'application'])
  page.service()
  assert.deepEqual(launched, ['push:/pages/help/index'])
  assert.match(read('pages/apply/index.wxml'), /status==='disabled'[\s\S]*联系客服/)
})

test('an expired date kept from an earlier application stops the submit before any upload', async (t) => {
  const sent = []
  t.mock.method(api, 'request', async (action) => {
    sent.push(action)
    if (action === 'login') return signedIn({ application: { status: 'rejected', reason: '' } })
    if (action === 'application') return { status: 'rejected', areas: [], photos: {}, expiry: {} }
    throw Error('unexpected ' + action)
  })
  const page = open('apply')
  page.onLoad()
  await page.refresh()
  const year = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
  page.setData({ name: '王师傅', plate: '吉H12345', model: '大众捷达' })
  for (const kind of ['idCard', 'license', 'vehicleLicense', 'vehiclePhoto', 'face'])
    page.photo({ detail: { kind, path: 'wxfile://tmp/' + kind + '.jpg' } })
  for (const kind of ['license', 'vehicleLicense', 'permit', 'insurance'])
    page.date({ detail: { kind, value: kind === 'permit' ? '2020-01-01' : year } })
  await page.submit()
  assert.equal(page.data.field, 'permit')
  assert.match(page.data.error, /营运证已过期/)
  assert.deepEqual(sent, ['login', 'application'])
})

test('profile changes validate the plate, never invent seats and wait while one is pending', async (t) => {
  open('profile')
  const { changeRequest } = require('../.test-build/pages/profile/index')
  const p = { name: '王师傅', plate: '吉H12345', model: '大众捷达', seats: 0, pending: null }
  const form = (extra) => ({
    plate: '吉H12345',
    model: '大众捷达',
    seats: 0,
    photos: {},
    expiry: {},
    ...extra,
  })
  assert.match(changeRequest(p, form({ plate: 'bad' })).error, /车牌/)
  assert.match(changeRequest(p, form()).error, /没有变化/)
  assert.deepEqual(changeRequest(p, form({ plate: ' 吉h 54321 ' })).change, { plate: '吉H54321' })
  assert.deepEqual(changeRequest(p, form({ photos: { license: 'wxfile://a' } })).change, {})
  assert.deepEqual(changeRequest(p, form({ seats: 5 })).change, { seats: 5 })
  assert.match(changeRequest(p, form({ expiry: { permit: '2020-01-01' } })).error, /已过期/)

  const sent = []
  let profile = {
    ...p,
    phone: '',
    avatar: '',
    tags: [],
    photos: [],
    expiry: {},
    papers: { expired: [], expiring: [] },
  }
  t.mock.method(api, 'request', async (action, input) => {
    sent.push([action, input])
    return action === 'profile' ? profile : {}
  })
  const page = open('profile')
  await page.load()
  assert.equal(page.data.seats, 0)
  page.edit()
  page.input({ currentTarget: { dataset: { field: 'plate' } }, detail: { value: '吉H99999' } })
  page.edit()
  page.edit()
  assert.equal(page.data.plate, '吉H12345', 'cancelling drops unsent edits')
  page.photo({ detail: { kind: 'license', path: 'wxfile://new.jpg' } })
  sent.length = 0
  t.mock.method(api, 'request', async (action, input) => {
    sent.push([action, input])
    if (action === 'reserveUpload') return { cloudPath: 'p', fileID: 'cloud://env/p' }
    return action === 'profile' ? profile : {}
  })
  wx.cloud = { uploadFile: async () => ({ fileID: 'cloud://env/p' }) }
  await page.submit()
  const change = sent.find(([action]) => action === 'requestChange')[1]
  assert.equal('seats' in change, false)
  assert.equal('plate' in change, false)
  profile = {
    ...profile,
    pending: { plate: '', model: '', seats: 0, photos: [], expiry: {}, submittedAt: 1 },
  }
  await page.load()
  page.edit()
  assert.equal(page.data.editing, false)
  assert.match(read('pages/profile/index.wxml'), /editing\|\|!profile\.pending/)
})

test('help follows the role in use on every show and words ticket states for users', async (t) => {
  t.mock.method(api, 'request', async (action) => {
    if (action === 'login') return signedIn({ driver: driver({ online: true }) })
    if (action === 'help') return { faq: [], hotline: '' }
    if (action === 'tickets')
      return [{ id: 't', kind: 'complaint', status: 'open', content: '绕路', createdAt: 0, mine: true }]
    return {}
  })
  const page = open('help')
  assert.equal(page.data.driver, false)
  await session.signIn()
  page.onShow()
  await flush()
  assert.equal(page.data.driver, true)
  assert.equal(page.data.tickets[0].status, '待处理')
  assert.equal(page.data.tickets[0].tone, 'warn')
  assert.doesNotMatch(read('pages/help/index.wxml'), /is-status/)
})

test('rating tags read as Chinese text', async (t) => {
  t.mock.method(api, 'request', async (action) =>
    action === 'driverStats'
      ? { onlineMinutes: 0 }
      : [{ id: '1-0', stars: 5, tags: ['车内整洁', '不吸烟'], comment: '', createdAt: 1 }],
  )
  const page = open('center')
  await page.load()
  assert.equal(page.data.ratings[0].tags, '车内整洁、不吸烟')
  assert.match(read('pages/center/index.wxss'), /score-night/)
})

test('a shared trip that needs sign-up explains it and offers a retry', async (t) => {
  t.mock.method(global, 'setTimeout', () => 0)
  t.mock.method(global, 'clearTimeout', noop)
  t.mock.method(api, 'request', async () => {
    throw new api.ApiError('账号不可用，请联系客服', 'UNAUTHENTICATED')
  })
  const page = open('share')
  const { signUpMessage } = require('../.test-build/pages/share/index')
  page.onLoad({ token: 'tok' })
  await page.onShow()
  assert.equal(page.data.ready, false)
  assert.equal(page.data.error, signUpMessage)
  assert.equal(page.data.canRetry, true)
  page.onUnload()
})

test('the SOS dialog ignores a late address once removed', (t) => {
  let component
  global.Component = (def) => {
    component = def
  }
  t.after(() => delete global.Component)
  delete require.cache[require.resolve('../.test-build/components/sos-dialog/index')]
  require('../.test-build/components/sos-dialog/index')
  const instance = { data: { closed: false } }
  component.lifetimes.detached.call(instance)
  assert.equal(instance.data.closed, true)
})

test('static markup: accessible roles, emergency wording, sitemap and no leftover component', () => {
  for (const file of ['components/tab-dock/index.wxml', 'pages/help/index.wxml', 'pages/share/index.wxml'])
    assert.doesNotMatch(read(file), / role="/, file)
  assert.match(read('components/tab-dock/index.wxml'), /aria-role="tablist"/)
  assert.match(read('components/action-sheet/index.wxml'), />紧急求助</)
  assert.doesNotMatch(read('components/papers-form/index.wxml'), /uploaded/)
  const sitemap = JSON.parse(read('sitemap.json'))
  assert.ok(sitemap.rules.some((r) => r.action === 'disallow' && r.page === 'pages/share/index'))
  assert.equal(fs.existsSync(path.join(root, 'components/step-bar')), false)
})
