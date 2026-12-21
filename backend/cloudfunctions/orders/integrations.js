const https = require('node:https')
const { validPlace } = require('./dispatch')
const { check } = require('./errors')
function reverse(location) {
  check(validPlace(location))
  const key = process.env.TENCENT_MAP_KEY
  if (!key) return { address: '' }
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
// The caller has reserved a delivery attempt and loaded the current trip.
// Never put the driver's own number in a message: only the order's masked number, if it has one.
async function notify(cloud, order, d) {
  const templateId = process.env.ACCEPT_TEMPLATE_ID
  check(templateId, '通知模板未配置', 'NOT_CONFIGURED')
  const values = {
    name: d.name,
    plate: d.plate,
    pickup: order.pickupAddress.slice(0, 20),
    status: '司机已接单',
    phone: order.privacyNumber || '',
  }
  const fields = JSON.parse(process.env.ACCEPT_TEMPLATE_FIELDS || '{}')
  const data = {}
  for (const [key, field] of Object.entries(fields)) {
    check(Object.hasOwn(values, field))
    if (field === 'phone' && !values.phone) continue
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
module.exports = { notify, reverse }
