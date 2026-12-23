// Real addresses and road routes for the offline demo in WeChat Developer Tools. Runs the backend's own
// Tencent map code on this computer, so the server key never enters the Mini Program.
// Usage: set TENCENT_MAP_KEY, run `npm run build` once, then `npm run map:helper`.
const http = require('node:http')
const { reverse } = require('../backend/cloudfunctions/orders/notify/integrations')
const { directions, routeLimitMeters } = require('../backend/cloudfunctions/orders/booking/places')
const { validPlace, distance } = require('../backend/cloudfunctions/orders/shared/dispatch')

const port = 8788
const actions = {
  reverse: ({ location }) => reverse(location, 'demo'),
  route({ from, to }) {
    if (!validPlace(from) || !validPlace(to) || distance(from, to) > routeLimitMeters)
      throw Error('unsupported route')
    return directions(from, to, process.env.TENCENT_MAP_KEY)
  },
}
async function body(req) {
  let text = ''
  for await (const part of req) {
    text += part
    if (text.length > 4096) throw Error('request too large')
  }
  return JSON.parse(text)
}
const server = http.createServer(async (req, res) => {
  const name = (req.url || '').slice(1)
  const send = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  // A web page cannot send this header without a preflight, which is never granted.
  if (req.method !== 'POST' || !req.headers['x-map-helper'] || !Object.hasOwn(actions, name))
    return send(404, {})
  try {
    const data = await actions[name](await body(req))
    console.log(name + ' ok')
    send(200, data)
  } catch (error) {
    console.log(name + ' failed: ' + error.message)
    send(502, {})
  }
})
if (require.main === module) {
  if (!process.env.TENCENT_MAP_KEY) {
    console.error('TENCENT_MAP_KEY is not set')
    process.exit(1)
  }
  // This computer only: the helper spends the key's quota.
  server.listen(port, '127.0.0.1', () => console.log('Map helper ready on port ' + port))
}
module.exports = { server }
