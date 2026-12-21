// @ts-check
// Call records posted by the masked-number provider after a call between driver and passenger.
// The provider authenticates with PRIVACY_CALLBACK_TOKEN; the binding id ties the call to an order.
const crypto = require('node:crypto')

function authorized(header) {
  const token = process.env.PRIVACY_CALLBACK_TOKEN
  if (!token || Buffer.byteLength(token) < 32 || typeof header !== 'string') return false
  const a = Buffer.from(header)
  const b = Buffer.from(token)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
const text = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : '')

async function callRecord(db, headers, body) {
  if (!authorized(headers['x-callback-token'] || headers['X-Callback-Token']))
    return { status: 401, body: { message: 'unauthorized' } }
  const callId = text(body?.callId, 100)
  const bindingId = text(body?.bindingId, 100)
  if (!callId || !bindingId) return { status: 400, body: { message: 'invalid' } }
  const url = text(body.url, 500)
  if (url && !url.startsWith('https://')) return { status: 400, body: { message: 'invalid' } }
  const seconds = Number.isSafeInteger(body.seconds) && body.seconds >= 0 ? body.seconds : 0
  const order = (await db.find('orders', { privacyBinding: bindingId }, { limit: 1, fields: ['_id'] }))[0]
  await db.set('recordings', 'call:' + callId, {
    orderId: order?._id || null,
    callId,
    url: url || null,
    seconds,
    createdAt: Date.now(),
  })
  return { status: 200, body: { ok: true } }
}
module.exports = { callRecord, authorized }
