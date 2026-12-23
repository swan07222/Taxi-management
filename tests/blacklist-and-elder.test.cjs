// 黑名单, 助老模式 and the 客服 online hours.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {
  blockDriver,
  unblockDriver,
  blocklist,
  isBlocked,
} = require('../backend/cloudfunctions/orders/safety/blocks')
const { validCommand, knownAction } = require('../backend/cloudfunctions/orders/shared/contracts')

const read = (path) => fs.readFileSync(path, 'utf8')

// A tiny database: just what the blacklist handlers touch.
function fixture() {
  const data = {
    users: { p1: { status: 'active' }, p2: { status: 'active' } },
    drivers: { d1: { name: '王师傅', plate: '吉H12345' } },
    orders: {
      matched: { passengerOpenid: 'p1', driverId: 'd1' },
      lonely: { passengerOpenid: 'p1', driverId: '' },
      other: { passengerOpenid: 'p2', driverId: 'd1' },
    },
    driverBlocks: {},
  }
  const repo = {
    command: { in: (ids) => ({ in: ids }) },
    read: async (table, id) => structuredClone(data[table][id]),
    find: async (table, filter) =>
      Object.entries(data[table])
        .map(([_id, row]) => ({ _id, ...structuredClone(row) }))
        .filter((row) =>
          Object.entries(filter).every(([k, v]) => (v?.in ? v.in.includes(row[k]) : row[k] === v)),
        ),
    add: async (table, id, row) => {
      data[table][id] ??= row
    },
    remove: async (table, id) => {
      delete data[table][id]
    },
  }
  return { data, db: { ...repo, runTransaction: (fn) => fn(repo) } }
}

test('a passenger blocks the driver of their own trip, and only that', async () => {
  const { db, data } = fixture()
  assert.deepEqual(await blockDriver(db, 'p1', { id: 'matched' }), { blocked: true, driverId: 'd1' })
  assert.ok(data.driverBlocks['p1:d1'])
  assert.equal(await isBlocked(db, 'p1', 'd1'), true)
  // Another passenger's list is untouched.
  assert.equal(await isBlocked(db, 'p2', 'd1'), false)
  // A trip nobody took, and somebody else's trip, name no driver to block.
  await assert.rejects(blockDriver(db, 'p1', { id: 'lonely' }), { business: true })
  await assert.rejects(blockDriver(db, 'p1', { id: 'other' }), { business: true })
})

test('blocking twice keeps one row and the list shows who it is', async () => {
  const { db, data } = fixture()
  await blockDriver(db, 'p1', { id: 'matched' })
  await blockDriver(db, 'p1', { id: 'matched' })
  assert.equal(Object.keys(data.driverBlocks).length, 1)
  const [row] = await blocklist(db, 'p1')
  assert.equal(row.id, 'd1')
  assert.equal(row.name, '王师傅')
  assert.equal(row.plate, '吉H12345')
  assert.deepEqual(await blocklist(db, 'p2'), [])
})

test('removing from the list lets the driver be offered calls again', async () => {
  const { db } = fixture()
  await blockDriver(db, 'p1', { id: 'matched' })
  assert.deepEqual(await unblockDriver(db, 'p1', { driverId: 'd1' }), { removed: true })
  assert.equal(await isBlocked(db, 'p1', 'd1'), false)
  // Removing again, or a driver who was never listed, is harmless.
  await unblockDriver(db, 'p1', { driverId: 'd1' })
  await unblockDriver(db, 'p1', { driverId: 'nobody' })
})

test('the new actions are known and validated', () => {
  for (const action of ['blocklist', 'blockDriver', 'unblockDriver']) assert.ok(knownAction(action))
  assert.ok(validCommand({ action: 'blocklist' }))
  assert.ok(validCommand({ action: 'blockDriver', id: 'o1' }))
  assert.ok(!validCommand({ action: 'blockDriver' }))
  assert.ok(validCommand({ action: 'unblockDriver', driverId: 'd1' }))
  assert.ok(!validCommand({ action: 'unblockDriver', driverId: '' }))
  assert.ok(!validCommand({ action: 'unblockDriver', driverId: 'x'.repeat(101) }))
})

test('every way a driver can get a call checks the blacklist', () => {
  const sql = read('backend/common/postgres/dispatch.cjs')
  // Open offers, assignment candidates and the "new call" alert all exclude blocked drivers.
  assert.equal((sql.match(/jdl\."driverBlocks"/g) || []).length, 3)
  assert.match(
    read('backend/cloudfunctions/orders/booking/service.js'),
    /isBlocked\(repo, o\.passenger, driver\.id\)/,
  )
  assert.match(
    read('backend/cloudfunctions/orders/booking/assign.js'),
    /isBlocked\(repo, order\.passenger, candidate\.id\)/,
  )
  assert.match(read('backend/cloudfunctions/admin/trips/orderops.js'), /driverBlocks/)
  const migration = read('backend/database/023_driver_blocks.sql')
  assert.match(migration, /CREATE TABLE "driverBlocks"/)
  assert.match(migration, /GRANT SELECT, INSERT, DELETE ON "driverBlocks" TO jdl_orders/)
  assert.match(migration, /GRANT SELECT ON "driverBlocks" TO jdl_admin/)
  // Neither role may UPDATE it, so a FOR UPDATE read would refuse every accept.
  assert.ok(require('../backend/common/postgres/schema.cjs').unlocked.has('driverBlocks'))
  assert.match(read('deployment/README.md'), /023_driver_blocks\.sql/)
})

test('the demo keeps a blacklisted driver away from the passenger', async () => {
  const storage = new Map()
  global.wx = {
    getStorageSync: (k) => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: (k) => storage.delete(k),
  }
  const demo = require('../.test-build/services/demo')
  const { local } = require('../.test-build/services/local')
  demo.reset()
  const s = demo.load()
  const order = {
    id: 'trip',
    passenger: 'demo-rider',
    pickup: s.pickup,
    destination: null,
    createdAt: 1,
    expiresAt: Date.now() + 60000,
    status: 'pending',
    driverId: '',
  }
  demo.save({ ...s, driver: { ...s.driver, online: true, place: s.pickup }, orders: [order] })
  assert.equal(demo.offers(demo.load()).length, 1)
  // Blocking needs a trip that had a driver.
  await assert.rejects(local.request('blockDriver', { id: 'trip' }), { code: 'FORBIDDEN' })
  demo.save({
    ...demo.load(),
    orders: [{ ...order, status: 'completed', driverId: s.driver.id, completedAt: 2 }],
  })
  await local.request('blockDriver', { id: 'trip' })
  assert.equal((await local.request('blocklist', {})).length, 1)
  demo.save({ ...demo.load(), orders: [order] })
  assert.equal(demo.offers(demo.load()).length, 0)
  await local.request('unblockDriver', { driverId: s.driver.id })
  assert.equal((await local.request('blocklist', {})).length, 0)
  assert.equal(demo.offers(demo.load()).length, 1)
})

test('the 我的 page links to the blacklist and explains it', () => {
  const page = read('frontend/miniprogram/pages/account/index.wxml')
  const code = read('frontend/miniprogram/pages/account/index.ts')
  assert.match(page, /data-page="blacklist"/)
  assert.match(page, /司机被加入黑名单后平台将不会为您指派该司机/)
  assert.match(code, /blacklist: '黑名单'/)
  // Only passengers have a list; the entry is not shown on the driver side.
  assert.match(page, /wx:if="\{\{role==='passenger'\}\}"[^>]*data-page="blacklist"/)
})

test('客服与投诉 shows when the service answers', () => {
  assert.match(read('frontend/miniprogram/pages/help/index.ts'), /serviceHours = '9:00-17:00'/)
  const page = read('frontend/miniprogram/pages/help/index.wxml')
  assert.match(page, /在线时间/)
  assert.match(page, /\{\{serviceHours\}\}/)
  // The hours show even when no hotline number is configured.
  assert.doesNotMatch(page, /<view class="group surface" wx:if="\{\{hotline\}\}">/)
})

test('助老模式 is a switch on the booking screen with one big call button', () => {
  const page = read('frontend/miniprogram/pages/passenger/index.wxml')
  const code = read('frontend/miniprogram/pages/passenger/index.ts')
  assert.match(page, /助老模式/)
  assert.match(page, /bindtap="setMode"/)
  assert.match(page, /class="elder-call[^"]*"[^>]*bindtap="callTaxi"/)
  // It replaces the booking panel only while idle and when a pickup can be shown.
  assert.match(page, /wx:if="\{\{elder&&phase==='idle'&&!blocked&&!locationOff&&!unnamed\}\}" class="elder"/)
  assert.match(page, /<view wx:else class="tray sheet [^"]*'tray-hidden'/)
  // The emergency button stays reachable in this mode.
  assert.match(page, /elder-sos/)
  // The client asked for no customer service call here; 客服与投诉 keeps the hotline.
  assert.doesNotMatch(page, /电话联系客服|callHotline/)
  assert.match(read('frontend/miniprogram/pages/help/index.wxml'), /callHotline/)
  assert.match(code, /setStorageSync\(elderKey, elder\)/)
  for (const handler of ['setMode', 'callTaxi', 'searchPickup', 'blockDriver'])
    assert.match(code, new RegExp('\\b' + handler + '\\('))
})
