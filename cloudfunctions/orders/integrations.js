const https = require('node:https')
const { validPlace } = require('./dispatch')
const { check } = require('./errors')
const { repository } = require('./repository')
function reverse(location) {
  check(validPlace(location))
  const key = process.env.TENCENT_MAP_KEY
  if (!key) return { address: '' }
  const url = new URL('https://apis.map.qq.com/ws/geocoder/v1/')
  url.searchParams.set('key', key)
  url.searchParams.set('location', location.latitude + ',' + location.longitude)
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('地址解析失败，请手动选点'))
    const req = https.get(url, (res) => {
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
          if (!address || json.status !== 0) return fail()
          resolve({ address: address.slice(0, 120) })
        } catch {
          fail()
        }
      })
    })
    req.setTimeout(4000, () => req.destroy(Error('timeout')))
    req.on('error', fail)
  })
}
// Send once, only after the transaction that changed pending to accepted commits.
async function notify(cloud, db, id) {
  const repo = repository(db)
  const order = await repo.read('orders', id)
  const templateId = process.env.ACCEPT_TEMPLATE_ID
  if (!templateId || !order?.subscribed || order.status !== 'accepted') return
  const d = await repo.read('drivers', order.driverId)
  const values = {
    name: d.name,
    plate: d.plate,
    pickup: order.pickupAddress.slice(0, 20),
    status: '司机已接单',
    phone: d.phone,
  }
  const fields = JSON.parse(process.env.ACCEPT_TEMPLATE_FIELDS || '{}')
  const data = {}
  for (const [key, field] of Object.entries(fields)) {
    check(Object.hasOwn(values, field))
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
