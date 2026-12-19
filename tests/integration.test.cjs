const test = require('node:test')
const assert = require('node:assert/strict')
const { route, sweep } = require('../cloudfunctions/orders')
const { distance } = require('../cloudfunctions/orders/dispatch')
const Place = { name: '模拟上车点', latitude: 42, longitude: 129 }
const driverPhone = '13900000000'
const passengerPhone = '13800000000'
function fixture() {
  const tables = {
    users: {},
    orders: {},
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    drivers: {
      car: {
        _id: 'car',
        status: 'active',
        name: '测试司机',
        plate: '测试车牌',
        phone: driverPhone,
        vehicleModel: '测试车型',
        online: false,
      },
    },
  }
  const messages = []
  const verifications = []
  const wechat = {
    openapi: {
      phonenumber: {
        getPhoneNumber: async ({ code }) => {
          verifications.push(code)
          return { phoneInfo: { purePhoneNumber: code === 'driver' ? driverPhone : passengerPhone } }
        },
      },
      subscribeMessage: { send: async (data) => messages.push(data) },
    },
  }
  function matches(row, query) {
    return Object.entries(query).every(([key, value]) =>
      typeof value === 'function' ? value(row[key]) : row[key] === value,
    )
  }
  const db = {
    Geo: {
      Point: class {
        constructor(longitude, latitude) {
          Object.assign(this, { longitude, latitude })
        }
      },
    },
    command: {
      gte: (x) => (y) => y >= x,
      lte: (x) => (y) => y <= x,
      gt: (x) => (y) => y > x,
      neq: (x) => (y) => y !== x,
    },
    runTransaction: async (fn) => fn(db),
    collection(table) {
      const rows = tables[table]
      return {
        doc(id) {
          return {
            async get() {
              return { data: structuredClone(rows[id] || null) }
            },
            async set({ data }) {
              rows[id] = { ...data, _id: id }
            },
            async update({ data }) {
              Object.assign(rows[id], data)
            },
          }
        },
        async add({ data }) {
          const _id = table + Object.keys(rows).length
          rows[_id] = { ...data, _id }
          return { _id }
        },
        where(query) {
          const data = Object.values(rows).filter((r) => matches(r, query))
          return {
            field() {
              return this
            },
            limit() {
              return this
            },
            get: async () => ({ data }),
            count: async () => ({ total: data.length }),
          }
        },
        aggregate() {
          let list
          return {
            geoNear({ near, key, query, maxDistance }) {
              list = Object.values(rows)
                .filter((r) => matches(r, query))
                .map((r) => ({ ...r, meters: distance(near, r[key]) }))
                .filter((r) => r.meters <= maxDistance)
              return this
            },
            project() {
              return this
            },
            count() {
              list = [{ available: list.length }]
              return this
            },
            end: async () => ({ list }),
          }
        },
      }
    },
  }
  const call = (user, action, fields = {}) => route(db, user, { action, ...fields }, wechat)
  return { db, tables, call, verifications, messages }
}
test('two distinct identities complete a pickup through the cloud routes, including one post-commit notification', async () => {
  const { call, messages, verifications } = fixture()
  process.env.ACCEPT_TEMPLATE_ID = 'fixture'
  process.env.ACCEPT_TEMPLATE_FIELDS = '{"thing1":"plate"}'
  const passenger = await call('p', 'login', { role: 'driver' })
  assert.equal(passenger.driver, null)
  await assert.rejects(call('p', 'create', { pickup: Place, requestId: 'without-phone' }))
  await call('p', 'login', { code: 'rider' })
  await call('p', 'login', { code: 'rider' })
  const driver = await call('d', 'login', { code: 'driver' })
  assert.equal(driver.driver.plate, '测试车牌')
  assert.deepEqual(verifications, ['rider', 'driver'])
  await assert.rejects(call('p', 'duty', { online: true, location: Place }))
  await call('d', 'duty', { online: true, location: Place })
  assert.equal((await call('p', 'availability', { location: Place })).available, 1)
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'fixture-001', subscribed: true })
  const offers = await call('d', 'nearby', { location: Place })
  assert.equal(offers[0].id, id)
  assert.equal(JSON.stringify(offers).includes(passengerPhone), false)
  await assert.rejects(call('d', 'get', { id }))
  await call('d', 'accept', { id, location: Place })
  await call('d', 'accept', { id, location: Place })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].touser, 'p')
  assert.equal((await call('p', 'availability', { location: Place })).available, 0)
  assert.equal((await call('d', 'get', { id })).phone, passengerPhone)
  assert.equal((await call('p', 'get', { id })).driver.phone, driverPhone)
  await call('d', 'arrive', { id })
  assert.equal((await call('p', 'get', { id })).status, 'arrived')
  await call('d', 'complete', { id })
  assert.equal((await call('d', 'login')).driver.count, 1)
  assert.equal((await call('p', 'get', { id })).driver, undefined)
  assert.equal((await call('d', 'get', { id })).phone, undefined)
  assert.equal((await call('p', 'availability', { location: Place })).available, 1)
})
test('scheduled cleanup expires overdue calls without an open client', async () => {
  const { call, tables, db } = fixture()
  await call('p', 'login', { code: 'rider' })
  const { id } = await call('p', 'create', { pickup: Place, requestId: 'fixture-002' })
  tables.orders[id].expiresAt = Date.now() - 10
  await sweep(db)
  assert.equal(tables.orders[id].status, 'expired')
  assert.equal(tables.users.p.activeOrderId, '')
  assert.equal((await sweep(db)).checked, 0)
})
