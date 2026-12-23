// The demo's map helper: the backend's Tencent map code behind a port only this computer can reach.
const test = require('node:test')
const assert = require('node:assert/strict')
const https = require('node:https')
const http = require('node:http')
const { EventEmitter } = require('node:events')
const { server } = require('../scripts/map-helper.cjs')
const from = { latitude: 42.9, longitude: 129.5, name: '起点' }
const to = { latitude: 42.91, longitude: 129.52, name: '终点' }
const storage = new Map()
let platform = 'devtools'
let requests = 0
let base = ''

global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
  removeStorageSync: (k) => storage.delete(k),
  getDeviceInfo: () => ({ platform }),
  request({ url, method, header, data, success, fail }) {
    requests++
    if (!base) return fail({ errMsg: 'request:fail' })
    fetch(url.replace('http://127.0.0.1:8788', base), { method, headers: header, body: JSON.stringify(data) })
      .then(async (r) => success({ statusCode: r.status, data: await r.json() }))
      .catch(fail)
  },
}
const { local } = require('../.test-build/services/local')

test.before(async () => {
  process.env.TENCENT_MAP_KEY = 'test-key'
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + server.address().port
})
test.after(() => {
  delete process.env.TENCENT_MAP_KEY
  server.closeAllConnections()
  server.close()
})
// Answers like the Tencent WebService.
function tencent(t, answer) {
  const urls = []
  t.mock.method(console, 'log', () => {})
  t.mock.method(https, 'get', (url, _options, done) => {
    urls.push(String(url))
    const res = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding() {}, destroy() {} })
    setImmediate(() => {
      done(res)
      res.emit('data', JSON.stringify(answer))
      res.emit('end')
    })
    return new EventEmitter()
  })
  return urls
}

test('Developer Tools shows the real address and road route', async (t) => {
  tencent(t, { status: 0, result: { address: '延吉市南岸胡同' } })
  assert.deepEqual(await local.request('reverse', { location: from }), { address: '延吉市南岸胡同' })
  t.mock.restoreAll()
  tencent(t, {
    status: 0,
    result: { routes: [{ distance: 3135, polyline: [42.9, 129.5, 5000, 10000, 5000, 10000] }] },
  })
  const route = await local.request('route', { from, to })
  assert.equal(route.meters, 3135)
  assert.equal(route.points.length, 3)
  assert.ok(Math.abs(route.points[2].latitude - 42.91) < 1e-9)
})

test('a refused lookup keeps the demo answer', async (t) => {
  tencent(t, { status: 121, message: 'quota' })
  const route = await local.request('route', { from, to })
  assert.equal(route.points.length, 13)
})

test('web pages and unknown paths are turned away without spending quota', async (t) => {
  const urls = tencent(t, { status: 0 })
  const ask = (path, method, headers) =>
    new Promise((resolve) =>
      http
        .request(base + path, { method, headers }, (res) => {
          res.resume()
          resolve(res.statusCode)
        })
        .end(method === 'POST' ? '{}' : undefined),
    )
  assert.equal(await ask('/route', 'POST', {}), 404)
  assert.equal(await ask('/route', 'OPTIONS', { 'access-control-request-headers': 'x-map-helper' }), 404)
  assert.equal(await ask('/toString', 'POST', { 'x-map-helper': '1' }), 404)
  assert.deepEqual(urls, [])
})

test('a phone never calls the helper, and a stopped helper is not asked every time', async () => {
  platform = 'android'
  requests = 0
  await local.request('route', { from, to })
  assert.equal(requests, 0)
  platform = 'devtools'
  base = ''
  for (let i = 0; i < 3; i++) assert.equal((await local.request('route', { from, to })).points.length, 13)
  assert.equal(requests, 1)
})
