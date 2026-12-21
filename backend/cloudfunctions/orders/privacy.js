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
            const ok = res.statusCode === 200 && /^\+?\d{5,20}$/.test(json.number)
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
    // Fall back to the real number rather than leave the people unable to call.
    req.on('error', () => resolve(null))
    req.end(body)
  })
}
module.exports = { bind, configured }
