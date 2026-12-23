// @ts-check
// Masked numbers (隐私号) through an HTTP provider. Off unless PRIVACY_NUMBER_URL is set.
//
// Request:  POST PRIVACY_NUMBER_URL  Authorization: Bearer PRIVACY_NUMBER_TOKEN
//           {"orderId": "...", "a": "13800000000", "b": "13900000000", "expireMinutes": 120}
// Response: {"number": "17000000000", "bindingId": "..."}
// The provider forwards calls between a and b through the number and may post call records to
// the staff service at POST .../call-record (see deployment/README.md).
const https = require('node:https')

function configured() {
  return !!process.env.PRIVACY_NUMBER_URL && !!process.env.PRIVACY_NUMBER_TOKEN
}
/** @returns {Promise<{ number: string, bindingId: string } | null>} */
function bind(orderId, a, b, expireMinutes = 120) {
  if (!configured()) return Promise.resolve(null)
  const url = new URL(String(process.env.PRIVACY_NUMBER_URL))
  if (url.protocol !== 'https:') return Promise.resolve(null)
  const body = JSON.stringify({ orderId, a, b, expireMinutes })
  return new Promise((resolve) => {
    const req = https.request(
      url,
      {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: 'Bearer ' + process.env.PRIVACY_NUMBER_TOKEN,
        },
      },
      (res) => {
        let buffer = ''
        res.setEncoding('utf8')
        res.on('data', (part) => {
          buffer += part
          if (buffer.length > 16384) req.destroy()
        })
        res.on('end', () => {
          try {
            const json = JSON.parse(buffer)
            const ok =
              res.statusCode === 200 &&
              typeof json.bindingId === 'string' &&
              json.bindingId.length > 0 &&
              json.bindingId.length <= 100 &&
              !json.bindingId.startsWith('claim:') &&
              /^\+?\d{5,20}$/.test(json.number)
            resolve(
              ok ? { number: json.number, bindingId: String(json.bindingId || '').slice(0, 100) } : null,
            )
          } catch {
            resolve(null)
          }
        })
        res.on('error', () => resolve(null))
      },
    )
    // Let the caller retry without disclosing a real number.
    req.on('error', () => resolve(null))
    req.end(body)
  })
}
const ttlMinutes = 120
function current(order, now = Date.now()) {
  return order.privacyUntil > now ? order.privacyNumber : ''
}
// Retire old assignments even if the provider was still binding during a hand-back.
// The provider must treat repeated revocations of the same binding ID as success.
// Expired bindings need no call and are dropped first. Live ones are revoked in batches until the
// queue is empty or the time budget runs out, so a burst of hand-backs does not wait for hours.
async function drainBindings(db, now = Date.now(), budgetMs = 8000) {
  const url = process.env.PRIVACY_REVOKE_URL
  const ready = url?.startsWith('https://') && process.env.PRIVACY_NUMBER_TOKEN
  const started = Date.now()
  for (let round = 0; round < 20 && Date.now() - started < budgetMs; round++) {
    const expired = await db.find('retiredBindings', { expiresAt: db.command.lte(now) }, { limit: 200 })
    for (const row of expired) await db.remove('retiredBindings', row._id)
    if (expired.length < 200) break
  }
  let failed = 0
  while (ready && Date.now() - started < budgetMs) {
    const due = await db.find(
      'retiredBindings',
      { retryAt: db.command.lte(now), expiresAt: db.command.gt(now) },
      { sort: [['retryAt', 'asc']], limit: 20 },
    )
    await Promise.all(
      due.map(async (row) => {
        try {
          const res = await fetch(String(url), {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(4000),
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + process.env.PRIVACY_NUMBER_TOKEN,
            },
            body: JSON.stringify({ bindingId: row._id }),
          })
          await res.body?.cancel()
          if (!res.ok && res.status !== 404) throw Error('revocation failed')
        } catch {
          failed++
          // Failed rows wait a minute, so this pass moves on to the rest of the queue.
          await db.update('retiredBindings', row._id, { retryAt: now + 60000 })
          return
        }
        await db.remove('retiredBindings', row._id)
      }),
    )
    if (due.length < 20) break
  }
  if (db.clearRecordingBindings) await db.clearRecordingBindings(now)
  return failed
}
module.exports = { bind, configured, current, ttlMinutes, drainBindings }
