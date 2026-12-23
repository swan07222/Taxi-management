// The live 紧急求助 feed for the console and the callback details of one call.
const { randomUUID } = require('node:crypto')
const { requireValue, value } = require('../core/policy')
const { inScope, deny } = require('../core/operations')
const { log } = require('../core/audit')
const jwt = require('jsonwebtoken')
const { reporterOf } = require('./risk')

// A short-lived ticket for the gateway, limited to the role's areas.
function sosTicket(role) {
  const secret = process.env.REALTIME_SECRET
  if (!secret || Buffer.byteLength(secret) < 32 || role.scope.length > 30) return { ticket: '' }
  const channels = role.scope.length ? role.scope.map((id) => 'sos:' + id) : ['sos']
  return {
    ticket: jwt.sign({ channels, browser: true }, secret, {
      audience: 'jdl-live',
      jwtid: randomUUID(),
      expiresIn: 120,
    }),
  }
}
async function sosContact(db, admin, role, id) {
  if (!role.permissions.includes('sensitive')) throw deny()
  const row = await db.read('alerts', value(id, 100))
  requireValue(row && row.kind === 'sos' && !row.handled, '求助不存在或已处理')
  inScope(role, row.areaId, row.zoneId)
  const reporter = reporterOf(row)
  const driver = reporter === 'driver'
  const reporterId = reporter && (driver ? row.driverId : row.passengerOpenid)
  const person = reporterId && (await db.read(driver ? 'drivers' : 'users', reporterId))
  const match = /（(-?\d{1,3}\.\d{5}),(-?\d{1,2}\.\d{5})）$/.exec(row.detail)
  const point = row.locationErased
    ? ''
    : row.location
      ? row.location.latitude.toFixed(5) + ',' + row.location.longitude.toFixed(5)
      : match && Math.abs(+match[1]) <= 180 && Math.abs(+match[2]) <= 90
        ? match[2] + ',' + match[1]
        : ''
  await log(db, admin._id, 'sosContact', id)
  return { phone: /^1\d{10}$/.test(person?.phone || '') ? person.phone : '', point }
}
module.exports = { sosTicket, sosContact }
