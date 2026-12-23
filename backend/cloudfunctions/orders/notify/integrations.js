const https = require('node:https')
const { validPlace } = require('../shared/dispatch')
const { check } = require('../core/errors')
const throttle = require('../core/throttle')
// Addresses for recently resolved spots, so map drags and retries reuse one paid lookup.
const addresses = throttle.memo(2000, 30 * 60000)
async function reverse(location, uid = '', db = null) {
  check(validPlace(location))
  const key = process.env.TENCENT_MAP_KEY
  if (!key) return { address: '' }
  const spot = throttle.cell(location)
  const known = addresses.get(spot)
  if (known) return { address: known }
  if (db) await throttle.shared(db, 'reverse:' + uid, 30, 60000)
  else throttle.limit('reverse:' + uid, 30, 60000)
  const result = await lookup(location, key)
  addresses.set(spot, result.address)
  return result
}
/** @returns {Promise<{ address: string }>} */
function lookup(location, key) {
  const url = new URL('https://apis.map.qq.com/ws/geocoder/v1/')
  url.searchParams.set('key', key)
  url.searchParams.set('location', location.latitude + ',' + location.longitude)
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('地址解析失败，请手动选点'))
    const req = https.get(url, { signal: AbortSignal.timeout(4000) }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy()
        return fail()
      }
      let buffer = ''
      res.setEncoding('utf8')
      res.on('data', (part) => {
        buffer += part
        if (buffer.length > 262144) req.destroy(Error('response too large'))
      })
      res.on('error', fail)
      res.on('end', () => {
        try {
          const json = JSON.parse(buffer)
          const address = json.result?.formatted_addresses?.recommend || json.result?.address
          if (typeof address !== 'string' || !address || json.status !== 0) return fail()
          resolve({ address: address.slice(0, 120) })
        } catch {
          fail()
        }
      })
    })
    req.on('error', fail)
  })
}
// Subscription templates per passenger notice. Each template's field map names which value goes
// in which template field, e.g. {"thing1":"pickup","phrase2":"status"}.
const templates = {
  accepted: ['ACCEPT_TEMPLATE_ID', 'ACCEPT_TEMPLATE_FIELDS'],
  arrived: ['ARRIVE_TEMPLATE_ID', 'ARRIVE_TEMPLATE_FIELDS'],
  closed: ['CLOSED_TEMPLATE_ID', 'CLOSED_TEMPLATE_FIELDS'],
}
const closedStatus = (order) =>
  order.status === 'expired' ? '暂时无人接单' : order.cancelBy === 'admin' ? '平台已取消' : '司机已取消'
// The caller has reserved a delivery attempt and loaded the current trip.
// Never put the driver's own number in a message: only the order's masked number, if it has one.
async function notify(cloud, order, d, event = 'accepted') {
  const [idKey, fieldsKey] = templates[event] || []
  const templateId = idKey && process.env[idKey]
  check(templateId, '通知模板未配置', 'NOT_CONFIGURED')
  const values = {
    name: d?.name || '',
    plate: d?.plate || '',
    pickup: order.pickupAddress.slice(0, 20),
    status:
      event === 'accepted' ? '司机已接单' : event === 'arrived' ? '司机已到达上车点' : closedStatus(order),
    phone: require('../safety/privacy').current(order) || '',
    reason: (order.reason || (order.status === 'expired' ? '附近暂无可接单司机' : '')).slice(0, 20),
  }
  const fields = JSON.parse(process.env[fieldsKey] || '{}')
  const data = {}
  for (const [key, field] of Object.entries(fields)) {
    check(Object.hasOwn(values, field))
    if ((field === 'phone' || field === 'name' || field === 'plate' || field === 'reason') && !values[field])
      continue
    data[key] = { value: values[field] }
  }
  check(Object.keys(data).length > 0)
  await cloud.openapi.subscribeMessage.send({
    touser: order.passengerOpenid,
    templateId,
    page: 'pages/passenger/index',
    data,
  })
}
module.exports = { notify, reverse, addresses }
