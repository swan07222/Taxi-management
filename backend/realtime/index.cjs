// Internal HTTP service. The public load balancer terminates TLS and forwards Upgrade.
const { createServer } = require('node:http')
const { WebSocketServer, WebSocket } = require('ws')
const jwt = require('jsonwebtoken')
const { createClient } = require('redis')
const { connect } = require('./shared/postgres/index.cjs')

// Browser sockets carry staff-only SOS tickets in the protocol header.
function readTicket(req, secret) {
  const header = req.headers.authorization
  const protocol = req.headers['sec-websocket-protocol']
  const browser = protocol?.match(/^jdl-admin,\s*([\w.-]+)$/)
  if (req.url !== '/live' || (protocol && !browser) || (!browser && !header?.startsWith('Bearer ')))
    return null
  const {
    channels,
    jti,
    exp,
    browser: admin,
  } = jwt.verify(browser ? browser[1] : header.slice(7), secret, {
    algorithms: ['HS256'],
    audience: 'jdl-live',
    maxAge: '10m',
  })
  if (Boolean(browser) !== Boolean(admin) || typeof jti !== 'string' || !jti || !Number.isInteger(exp))
    return null
  if (!Array.isArray(channels) || !channels.length || channels.length > 30) return null
  const unique = new Set()
  for (const channel of channels) {
    if (typeof channel !== 'string' || !channel || unique.has(channel)) return null
    if (admin && channel !== 'sos' && !channel.startsWith('sos:')) return null
    unique.add(channel)
  }
  return { channels, jti, exp }
}

// Redis timeouts fail closed for both claims and health checks.
async function cacheReply(operation, timeoutMs) {
  let timer
  try {
    return await Promise.race([
      operation,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// Cell wakeups within this window reach each driver once.
const cellMergeMs = 1000
function gateway(secret, claim, ready = () => true) {
  if (!secret || Buffer.byteLength(secret) < 32) throw Error('Missing REALTIME_SECRET')
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128, perMessageDeflate: false })
  const groups = new Map()
  let closing = false
  const pending = new Set()
  // Upgrades waiting for Redis are no longer HTTP connections and are not yet ws clients.
  const handshakes = new Set()
  let flush
  const timers = new Map()
  const available = () => !closing && ready()
  const server = createServer((req, res) => {
    const status = req.url === '/health' ? (available() ? 200 : 503) : req.url === '/alive' ? 200 : 404
    res.writeHead(status, { 'Cache-Control': 'no-store' })
    res.end()
  })
  function signal(ws) {
    if (ws.readyState !== WebSocket.OPEN) return
    // A slow consumer must resync instead of losing a wakeup silently.
    if (ws.expires <= Date.now() || ws.bufferedAmount) return ws.terminate()
    ws.send('change')
  }
  // When an assigned driver's offer lapses, wake the passenger so their read hands the call on.
  function due(payload) {
    const split = payload.lastIndexOf(':')
    const id = payload.slice(0, split),
      at = Number(payload.slice(split + 1))
    const wait = at - Date.now() + 500
    if (split <= 0 || !Number.isFinite(wait) || wait > 600000) return
    clearTimeout(timers.get(id))
    timers.delete(id)
    if (timers.size >= 10000) return
    const timer = setTimeout(
      () => {
        timers.delete(id)
        notify('order:' + id)
      },
      Math.max(0, wait),
    )
    timer.unref()
    timers.set(id, timer)
  }
  function notify(channel) {
    if (channel.startsWith('due:')) return closing ? undefined : due(channel.slice(4))
    const group = groups.get(channel)
    if (!group || closing) return
    if (!channel.startsWith('cell:')) {
      for (const ws of group) signal(ws)
      return
    }
    // An offer refresh reads all watched cells. Merge bursts across cells per driver: a busy
    // area changes many offers a second, and each wake costs every listening driver a read.
    for (const ws of group) pending.add(ws)
    flush ??= setTimeout(() => {
      flush = undefined
      for (const ws of pending) signal(ws)
      pending.clear()
    }, cellMergeMs)
  }
  function subscribe(ws, channels, exp) {
    ws.alive = true
    ws.expires = exp * 1000
    for (const channel of channels) {
      if (!groups.has(channel)) groups.set(channel, new Set())
      groups.get(channel).add(ws)
    }
    ws.on('pong', () => {
      ws.alive = true
    })
    ws.on('message', () => ws.terminate())
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      pending.delete(ws)
      for (const channel of channels) {
        const group = groups.get(channel)
        group.delete(ws)
        if (!group.size) groups.delete(channel)
      }
    })
  }
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    // Sockets here are half-open: end() alone waits forever for a client that never closes its side,
    // and one such client would also keep the server from shutting down.
    const refuse = (status) =>
      socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n', () => socket.destroy())
    const reject = () => refuse('401 Unauthorized')
    if (!available()) return refuse('503 Service Unavailable')
    try {
      const ticket = readTicket(req, secret)
      if (!ticket) return reject()
      const { channels, jti, exp } = ticket
      handshakes.add(socket)
      let claimed
      try {
        claimed = await cacheReply(claim(jti, exp), 4000)
      } finally {
        handshakes.delete(socket)
      }
      if (socket.destroyed) return
      if (!claimed || !available() || exp * 1000 <= Date.now()) return reject()
      wss.handleUpgrade(req, socket, head, (ws) => subscribe(ws, channels, exp))
    } catch {
      if (!socket.destroyed) reject()
    }
  })
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive || ws.expires <= Date.now()) ws.terminate()
      else {
        ws.alive = false
        ws.ping()
      }
    }
  }, 20000)
  heartbeat.unref()
  function close() {
    if (closing) return
    closing = true
    for (const socket of handshakes) socket.destroy()
    handshakes.clear()
    clearTimeout(flush)
    pending.clear()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    clearInterval(heartbeat)
    for (const ws of wss.clients) ws.terminate()
    wss.close()
    server.close()
  }
  return { server, notify, close }
}

async function start(db, redis, secret) {
  let cacheHealthy = false
  const live = gateway(
    secret,
    (id, expiry) => redis.set('jdl:ticket:' + id, '1', { NX: true, EXAT: expiry }),
    () => redis.isReady && cacheHealthy,
  )
  // A dedicated session on every replica receives only committed wakeups.
  let listener
  try {
    listener = await db.pool.connect()
  } catch (error) {
    live.close()
    throw error
  }
  let stopped = false
  let checks
  function fatal() {
    if (stopped) return
    console.error('PostgreSQL listener unavailable')
    process.exitCode = 1
    close()
  }
  function probe() {
    // Detect half-open network connections even when there are no orders.
    const deadline = setTimeout(fatal, 5000)
    listener
      .query("SELECT 1 FROM pg_listening_channels() AS channel WHERE channel='jdl_changes'")
      .then(({ rowCount }) => {
        if (!rowCount) fatal()
      }, fatal)
      .finally(() => clearTimeout(deadline))
    checkCache()
  }
  async function checkCache() {
    try {
      cacheHealthy = (await cacheReply(redis.ping(), 3000)) === 'PONG'
    } catch {
      cacheHealthy = false
    }
  }
  function close() {
    if (stopped) return
    stopped = true
    clearInterval(checks)
    live.close()
    listener.release(true)
  }
  listener.on('error', fatal)
  listener.on('notification', ({ channel, payload }) => {
    if (channel === 'jdl_changes') live.notify(payload)
  })
  try {
    await listener.query('LISTEN jdl_changes')
    await checkCache()
    if (stopped) throw Error('Listener stopped')
    checks = setInterval(probe, 10000)
    checks.unref()
  } catch (err) {
    close()
    throw err
  }
  return { server: live.server, close }
}
async function main() {
  const url = process.env.REDIS_URL
  if (!url || (process.env.APP_ENV === 'prod' && !url.startsWith('rediss://')))
    throw Error('Invalid REDIS_URL')
  const port = Number(process.env.PORT || 8080)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid PORT')
  const redis = createClient({ url, disableOfflineQueue: true, commandsQueueMaxLength: 2048 })
  redis.on('error', () => console.error('Ticket cache unavailable'))
  const db = connect()
  await redis.connect()
  const live = await start(db, redis, process.env.REALTIME_SECRET)
  live.server.once('close', () => {
    redis.destroy()
    void db.close()
  })
  live.server.listen(port)
  process.once('SIGTERM', live.close)
  process.once('SIGINT', live.close)
}
if (require.main === module)
  main().catch(() => {
    console.error('Realtime startup failed')
    process.exit(1)
  })
module.exports = { gateway, start }
