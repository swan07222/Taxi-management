const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { connect } = require('node:net')
const { randomBytes } = require('node:crypto')
const { WebSocket } = require('../backend/realtime/node_modules/ws')
const { gateway } = require('../backend/realtime/index.cjs')
const { ticket } = require('../backend/cloudfunctions/orders/core/realtime')
const { cell } = require('../backend/cloudfunctions/orders/shared/dispatch')
test('live tickets can only wake their own audience once per handshake', { timeout: 6000 }, async (t) => {
  const secret = randomBytes(32).toString('hex'),
    seen = new Set()
  let down = false,
    ready = true
  const live = gateway(
    secret,
    async (id) => {
      if (down) throw Error('offline')
      if (seen.has(id)) return false
      seen.add(id)
      return true
    },
    () => ready,
  )
  t.after(() => live.close())
  live.server.listen(0, '127.0.0.1')
  await once(live.server, 'listening')
  const endpoint = 'http://127.0.0.1:' + live.server.address().port
  assert.equal((await fetch(endpoint + '/health')).status, 200)
  ready = false
  assert.equal((await fetch(endpoint + '/health')).status, 503)
  assert.equal((await fetch(endpoint + '/alive')).status, 200)
  const open = async (token) => {
    const socket = new WebSocket('ws://127.0.0.1:' + live.server.address().port + '/live', {
      headers: { Authorization: 'Bearer ' + token },
    })
    await once(socket, 'open')
    return socket
  }
  const key = ticket({ action: 'get' }, { status: 'pending', id: 'owned' }, secret)
  for (const status of ['completed', 'cancelled', 'expired'])
    assert.equal(ticket({ action: 'get' }, { status, id: 'owned' }, secret), undefined)
  await assert.rejects(open(key), /503/)
  ready = true
  await assert.rejects(open(key + 'x'), /401/)
  const jwt = require('../backend/realtime/node_modules/jsonwebtoken')
  const signed = jwt.sign({ browser: true, channels: ['sos:n'] }, secret, {
    audience: 'jdl-live',
    jwtid: 'test-admin',
    expiresIn: 60,
  })
  const browser = (token) =>
    new WebSocket('ws://127.0.0.1:' + live.server.address().port + '/live', ['jdl-admin', token])
  await assert.rejects(once(browser(key), 'open'), /401/)
  for (const channels of [[], ['sos', 'sos'], ['sos', 'order:owned'], ['sos', null]]) {
    const invalid = jwt.sign({ browser: true, channels }, secret, {
      audience: 'jdl-live',
      jwtid: 'invalid',
      expiresIn: 60,
    })
    await assert.rejects(once(browser(invalid), 'open'), /401/)
    assert.equal(seen.has('invalid'), false)
  }
  const admin = browser(signed)
  await once(admin, 'open')
  const alert = once(admin, 'message')
  live.notify('sos:n')
  assert.equal(String((await alert)[0]), 'change')
  await assert.rejects(once(browser(signed), 'open'), /401/)
  const passenger = await open(key)
  await assert.rejects(open(key), /401/)
  const location = { longitude: 129, latitude: 42 }
  const driver = await open(ticket({ action: 'nearby', location }, [], secret))
  let sent = 0
  passenger.on('message', () => sent++)
  let signals = 0
  driver.on('message', () => signals++)
  const update = once(driver, 'message')
  live.notify('order:foreign')
  for (let n = 0; n < 100; n++) live.notify('cell:' + cell(location))
  assert.equal(String((await update)[0]), 'change')
  const own = once(passenger, 'message')
  live.notify('order:owned')
  assert.equal(String((await own)[0]), 'change')
  assert.equal(sent, 1)
  assert.equal(signals, 1)
  down = true
  await assert.rejects(open(ticket({ action: 'nearby', location }, [], secret)), /401/)
})

test('shutdown closes an upgrade still waiting for a ticket claim', { timeout: 3000 }, async (t) => {
  const secret = randomBytes(32).toString('hex')
  const started = Promise.withResolvers()
  const claim = Promise.withResolvers()
  const live = gateway(secret, () => {
    started.resolve()
    return claim.promise
  })
  t.after(() => {
    claim.resolve(true)
    live.close()
  })
  live.server.listen(0, '127.0.0.1')
  await once(live.server, 'listening')
  const token = ticket({ action: 'get' }, { status: 'pending', id: 'owned' }, secret)
  const ws = new WebSocket('ws://127.0.0.1:' + live.server.address().port + '/live', {
    headers: { Authorization: 'Bearer ' + token },
  })
  const result = once(ws, 'open').then(
    () => 'opened',
    () => 'closed',
  )
  await started.promise
  live.close()
  assert.equal(await result, 'closed')
})

test(
  'a refused client that never closes its side cannot hold a socket or block shutdown',
  {
    timeout: 5000,
  },
  async (t) => {
    let ready = true
    const live = gateway(
      randomBytes(32).toString('hex'),
      async () => true,
      () => ready,
    )
    t.after(() => live.close())
    live.server.listen(0, '127.0.0.1')
    await once(live.server, 'listening')
    const upgrade =
      'GET /live HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'
    const clients = []
    t.after(() => clients.forEach((c) => c.destroy()))
    for (const status of [/401/, /503/]) {
      const client = connect({ port: live.server.address().port, host: '127.0.0.1', allowHalfOpen: true })
      client.on('error', () => {})
      clients.push(client)
      client.write(upgrade)
      assert.match(String((await once(client, 'data'))[0]), status)
      ready = false
    }
    const closed = once(live.server, 'close')
    live.close()
    await closed
  },
)
