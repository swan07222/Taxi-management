const test = require('node:test')
const assert = require('node:assert/strict')
const { config } = require('../.test-build/config')
config.environment = 'test'
config.templateId = 'template'
const calls = []
const location = { latitude: 42, longitude: 129 }
const session = {
  uid: 'real-test-identity',
  verified: true,
  blocked: false,
  driver: null,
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
      return { result: { ok: true, data: response, serverTime: Date.now() } }
    },
    database: () => ({
      collection: () => ({
        where: (query) => ({
          watch: (options) => {
            assert.deepEqual(query, { _id: 'order', passengerOpenid: session.uid })
            listener = options
            return { close: () => closed++ }
          },
        }),
      }),
    }),
  },
}
const { RideController } = require('../.test-build/pages/index/controller')
test('live transport can call after subscription refusal, watch only own order, follow arrival and stop on hide', async () => {
  const view = {}
  const c = new RideController({ render: (data) => Object.assign(view, data) })
  try {
    await c.show()
    assert.equal(view.available, 2)
    assert.equal(view.canSwitch, false)
    await c.run(() => c.primary())
    assert.deepEqual(calls.slice(-3), ['prompt', 'create', 'get'])
    await c.refresh()
    assert.equal(view.state, 'pending')
    active = {
      ...active,
      status: 'accepted',
      driver: { name: '师傅', phone: 'test', plate: 'A', location },
    }
    listener.onChange()
    await c.refresh()
    assert.equal(view.phone, 'test')
    assert.equal(closed, 1)
    c.hide()
    const count = calls.length
    await c.refresh()
    assert.equal(calls.length, count)
  } finally {
    c.hide()
    global.setInterval = timer
  }
})
