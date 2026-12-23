const jwt = require('jsonwebtoken')
const { randomUUID } = require('node:crypto')
const { active, cellsAround } = require('../shared/dispatch')
// Called only after the authenticated read and its authorization checks have succeeded.
function ticket(input, data, secret = process.env.REALTIME_SECRET) {
  if (!secret || Buffer.byteLength(secret) < 32) return
  let channels
  if (input.action === 'nearby') channels = cellsAround(input.location, 2500).map((cell) => 'cell:' + cell)
  else if (input.action === 'get' && data?.id && active(data)) channels = ['order:' + data.id]
  if (!channels?.length || channels.length > 30) return
  return jwt.sign({ channels }, secret, {
    algorithm: 'HS256',
    expiresIn: 600,
    audience: 'jdl-live',
    jwtid: randomUUID(),
  })
}
module.exports = { ticket }
