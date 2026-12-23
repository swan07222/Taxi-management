// A database connection lost in the middle of a transaction fails that request, not the whole process.
const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const { once } = require('node:events')
const { connect } = require('../backend/cloudfunctions/orders/shared/postgres/index.cjs')

const message = (type, body = Buffer.alloc(0)) => {
  const head = Buffer.alloc(5)
  head.write(type)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}

test(
  'a connection dropped inside a transaction rejects for the caller only',
  { timeout: 5000 },
  async (t) => {
    const ready = message('Z', Buffer.from('I'))
    // Just enough of the protocol: sign in, answer BEGIN, then drop the connection.
    const server = net.createServer((socket) => {
      let started = false
      socket.on('error', () => {})
      socket.on('data', (data) => {
        if (!started) {
          started = true
          socket.write(Buffer.concat([message('R', Buffer.alloc(4)), ready]))
        } else if (data.includes('BEGIN'))
          socket.write(Buffer.concat([message('C', Buffer.from('BEGIN\0')), ready]))
        else socket.destroy()
      })
    })
    t.after(() => server.close())
    t.mock.method(console, 'error', () => {})
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const db = connect('postgres://u:p@127.0.0.1:' + server.address().port + '/x')
    for (let n = 0; n < 2; n++) await assert.rejects(db.runTransaction((tx) => tx.read('users', 'a')))
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The broken client was thrown away, not returned to the pool.
    assert.equal(db.pool.totalCount, 0)
    await db.close()
  },
)
