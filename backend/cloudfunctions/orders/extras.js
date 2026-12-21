// @ts-check
// Contact, trip sharing, emergency reports, nickname, pickup points, help and driving routes.
const https = require('node:https')
const { randomBytes, createHash } = require('node:crypto')
const { check } = require('./errors')
const { transact } = require('./repository')
const { member } = require('./account')
const { active, validPlace, distance } = require('./dispatch')
const { leaseMs } = require('./contracts')
const { place } = require('./model')
const { raise } = require('./scores')
const privacy = require('./privacy')
const throttle = require('./throttle')

// Masked contact after drop-off, for lost items. Only the passenger may call; the driver may not
// reach a former passenger.
const { contactWindow } = require('./quality')
// Who may reach whom on this order: the passenger and the assigned driver while it is open, and
// the passenger for a day after a completed trip.
async function parties(repo, uid, id, now = Date.now()) {
  const order = await repo.read('orders', id)
  const passenger = order?.passengerOpenid === uid
  const recent =
    passenger && order.status === 'completed' && order.completedAt + contactWindow > now && !!order.driverId
  check(order && (active(order) || recent) && order.driverId, '订单已结束', 'STATE_CHANGED')
  const driver = await repo.read('drivers', order.driverId)
  check(passenger || driver?.boundOpenid === uid, '无权执行该操作')
  return { order, driver, passenger }
}
// Bind outside the transaction. A unique claim belongs to just one assignment.
const claimMs = 10000
const claimOf = (order) => Number(/^claim:(\d+):/.exec(order.privacyBinding || '')?.[1] || 0)
async function contact(db, uid, input) {
  await member(db, uid)
  const masked = privacy.configured()
  let claim = ''
  let expires = 0
  const first = await transact(db, async (repo, now) => {
    claim = ''
    const found = await parties(repo, uid, input.id, now)
    if (masked && !privacy.current(found.order, now) && now - claimOf(found.order) > claimMs) {
      claim = 'claim:' + now + ':' + randomBytes(12).toString('hex')
      expires = now + privacy.ttlMinutes * 60000
      await repo.update('orders', found.order._id, {
        privacyBinding: claim,
        privacyNumber: null,
        privacyUntil: null,
      })
    }
    return found
  })
  let binding = null
  if (claim)
    binding = await privacy.bind(
      first.order._id + ':' + (first.order.redispatches || 0) + ':' + claim.split(':')[2],
      first.order.passengerPhone,
      first.driver.phone,
      privacy.ttlMinutes,
    )
  else if (masked && !privacy.current(first.order)) await settled(db, input.id)
  let installed = false
  let outcome
  try {
    outcome = await transact(db, async (repo, now) => {
      installed = false
      const { order, driver, passenger } = await parties(repo, uid, input.id, now)
      check(
        order.driverId === first.order.driverId &&
          order.acceptedAt === first.order.acceptedAt &&
          order.redispatches === first.order.redispatches,
        '司机已变化，请刷新',
        'STATE_CHANGED',
      )
      // Record the attempt even when no number can be given: it is evidence for cancellation fault.
      const patch = {
        contacts: [
          ...(Array.isArray(order.contacts) ? order.contacts : []),
          { by: passenger ? 'passenger' : 'driver', at: now },
        ].slice(-50),
      }
      let number = privacy.current(order, now)
      const mine = claim && !number && order.privacyBinding === claim
      if (mine && binding && expires > now) {
        installed = true
        number = binding.number
        Object.assign(patch, {
          privacyNumber: binding.number,
          privacyBinding: binding.bindingId,
          privacyUntil: expires,
        })
      } else if (mine) patch.privacyBinding = null
      await repo.update('orders', order._id, patch)
      if (!number && masked) return null
      return { phone: number || (passenger ? driver.phone : order.passengerPhone), masked: !!number }
    })
  } catch (error) {
    installed = false
    throw error
  } finally {
    if (binding && !installed) {
      const latest = await db.read('orders', input.id)
      if (latest?.privacyBinding !== binding.bindingId)
        await db.add('retiredBindings', binding.bindingId, { expiresAt: expires })
    }
  }
  // With masked numbers configured, never fall back to a real number.
  check(outcome, '暂时无法接通，请稍后重试', 'CONTACT_UNAVAILABLE')
  return outcome
}
// Wait briefly for another caller's binding on the same order.
async function settled(db, id) {
  for (let i = 0; i < 20; i++) {
    const order = await db.read('orders', id)
    if (!order || privacy.current(order) || !claimOf(order)) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}
const shareMs = 12 * 3600000
async function share(db, uid, input) {
  return transact(db, async (repo, now) => {
    await member(repo, uid)
    const order = await repo.read('orders', input.id)
    check(order?.passengerOpenid === uid, '订单不存在', 'INVALID')
    check(['accepted', 'arrived', 'riding'].includes(order.status), '司机接单后才能分享行程', 'STATE_CHANGED')
    if (order.shareToken && order.shareUntil > now) return { token: order.shareToken }
    const token = randomBytes(18).toString('base64url')
    await repo.update('orders', order._id, { shareToken: token, shareUntil: now + shareMs })
    return { token }
  })
}
// What a contact the passenger shared with may see: no phone numbers, no route history.
// The share token is the permission: family members open the link without binding a phone, so no
// user record is needed. A WeChat identity still is, and an account staff have closed stays closed.
async function shared(db, uid, input) {
  check(typeof uid === 'string' && uid.length > 0, '账号不可用，请联系客服', 'UNAUTHENTICATED')
  const viewer = await db.read('users', uid)
  check(!viewer || viewer.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  return db.runTransaction(
    async (tx) => {
      const now = Date.now()
      const [order] = await tx.find('orders', { shareToken: input.token }, { limit: 1 })
      check(order && order.shareUntil > now, '分享已失效', 'STATE_CHANGED')
      const driver = order.driverId ? await tx.read('drivers', order.driverId) : null
      const live = order.driverId && active(order) ? await tx.read('driverPresence', order.driverId) : null
      return {
        status: order.status,
        pickup: order.pickupAddress,
        destination: order.destinationAddress || '',
        plate: driver?.plate || '',
        model: driver?.vehicleModel || '',
        driver: driver ? driver.name.slice(0, 1) + '师傅' : '',
        location:
          live?.activeOrderId === order._id && live?.location && live.lastSeenAt >= now - leaseMs
            ? place(live.location, '车辆位置')
            : null,
        updatedAt:
          (live?.activeOrderId === order._id && live?.lastSeenAt) ||
          order.completedAt ||
          order.cancelledAt ||
          order.createdAt,
      }
    },
    { readOnly: true },
  )
}
// Request: { action: 'sos', id?: orderId, incidentId?, location?: Place }. Either party of the order may raise
// it: the passenger of their own order, or the driver assigned to an open order. Without a usable
// order the alert still records who raised it and where.
const sosPerWindow = 5,
  sosWindowMs = 10 * 60000
async function sos(db, uid, input) {
  const id = typeof input.orderId === 'string' && !input.id ? input.orderId : input.id
  check(
    id === undefined || (typeof id === 'string' && id.length > 0 && id.length <= 100),
    '参数不正确',
    'INVALID',
  )
  return transact(db, async (repo, now) => {
    // member locks the caller until commit, serializing first delivery and all retries.
    // The key stays private and survives erasure to suppress late replays.
    const user = await member(repo, uid)
    const where = validPlace(input.location) ? repo.point(input.location) : null
    // Older clients send no incident ID: their alerts are not merged, but still count to the cap.
    const sosKey = input.incidentId
      ? createHash('sha256')
          .update(JSON.stringify([uid, input.incidentId]))
          .digest('hex')
      : null
    const [existing] = sosKey ? await repo.find('alerts', { sosKey }, { fields: ['_id'], limit: 1 }) : []
    if (existing) {
      // Lock against a concurrent claim, resolution or account cleanup.
      const row = await repo.read('alerts', existing._id)
      if (input.freshFix && where && !row.handled && !row.locationErased && row.locationVersion < 2) {
        await repo.update('alerts', row._id, { location: where, locationVersion: 2 })
      }
      return { received: true, reporter: row.reporter }
    }
    const driver = user.driverId ? await repo.read('drivers', user.driverId) : null
    const driverId = driver?.boundOpenid === uid ? driver._id : ''
    let order = id ? await repo.read('orders', id) : null
    let reporter = ''
    if (order?.passengerOpenid === uid) reporter = 'passenger'
    else if (order && driverId && order.driverId === driverId && active(order)) reporter = 'driver'
    else order = null
    if (!reporter) reporter = driverId && user.role === 'driver' ? 'driver' : 'passenger'
    // Retries of one incident are merged above. Separate incidents are capped, so a looping or
    // hostile client cannot flood the staff queue; the page still offers the 110 call.
    const recent = await repo.find(
      'alerts',
      {
        kind: 'sos',
        reporter,
        ...(reporter === 'driver' ? { driverId } : { passengerOpenid: uid }),
        createdAt: repo.command.gt(now - sosWindowMs),
      },
      { fields: ['_id'], limit: sosPerWindow },
    )
    check(recent.length < sosPerWindow, '求助已多次发送，紧急情况请直接拨打 110', 'RATE_LIMITED')
    await raise(repo, {
      sosKey,
      location: where,
      locationVersion: where ? (input.freshFix ? 2 : 1) : 0,
      kind: 'sos',
      reporter,
      orderId: order?._id || '',
      driverId: order?.driverId || (reporter === 'driver' ? driverId : ''),
      passengerOpenid: order?.passengerOpenid || (reporter === 'passenger' ? uid : ''),
      // Without an order area, raise() uses the driver's.
      areaId: order?.areaId || '',
      detail: (reporter === 'driver' ? '司机' : '乘客') + '发起紧急求助',
      createdAt: now,
    })
    return { received: true, reporter }
  })
}
async function nickname(db, uid, input) {
  const value = String(input.nickname || '').trim()
  // Same rule as the account page: full-width digits and separators cannot hide a phone number.
  const digits = value
    .replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-_.·\u3000\uff0d\u2014]/g, '')
  check(value.length <= 20 && !/\d{5,}/.test(digits), '称呼最多 20 个字，不能包含手机号', 'INVALID')
  return transact(db, async (repo) => {
    await member(repo, uid)
    await repo.update('users', uid, { nickname: value })
    return {}
  })
}
async function spots(db, uid, input) {
  await member(db, uid)
  check(validPlace(input.location), '参数不正确', 'INVALID')
  // Only spots in a box around the caller, so a city with many spots still finds the nearest.
  const { latitude, longitude } = input.location
  const lat = 1500 / 111195,
    lon = lat / Math.max(0.01, Math.cos((latitude * Math.PI) / 180))
  const box = { west: longitude - lon, south: latitude - lat, east: longitude + lon, north: latitude + lat }
  const rows = await db.find(
    'spots',
    { enabled: true, kind: 'pickup', location: db.command.within(box) },
    { limit: 300 },
  )
  return rows
    .map((row) => ({ row, meters: distance(input.location, place(row.location, row.name)) }))
    .filter((x) => x.meters <= 1500)
    .sort((a, b) => a.meters - b.meters)
    .slice(0, 8)
    .map(({ row }) => ({ id: row._id, name: row.name, ...place(row.location, row.name) }))
}
const defaultFaq = [
  { q: '怎样提高服务分？', a: '按时到达、礼貌服务、减少本人原因取消。评分和投诉处理结果都会影响服务分。' },
  {
    q: '收到指派订单不方便接怎么办？',
    a: '在倒计时内点「拒单」并选择原因，订单会转给其他司机。不回应会计为未应答。',
  },
  { q: '乘客对费用有异议怎么办？', a: '费用明细会展示给乘客。乘客可在行程记录中投诉，客服核实后处理。' },
  {
    q: '证照快到期了怎么办？',
    a: '在「司机资料」上传新证照并填写有效期，审核通过后生效。证照过期后不能接单。',
  },
  {
    q: '遇到紧急情况怎么办？',
    a: '点「紧急求助」可选择通知平台并拨打 110，或仅通知平台。确认后立即发送求助，获取定位后会尝试补充位置。',
  },
]
async function help(db, uid) {
  await member(db, uid)
  const settings = await db.read('settings', 'default')
  const faq = Array.isArray(settings?.faq) && settings.faq.length ? settings.faq : defaultFaq
  return { faq, hotline: settings?.hotline || '' }
}
// Driving route from the Tencent WebService when TENCENT_MAP_KEY is set, else the straight line.
function decodePolyline(coors) {
  const c = [...coors]
  for (let i = 2; i < c.length; i++) c[i] = c[i - 2] + c[i] / 1000000
  const points = []
  for (let i = 0; i + 1 < c.length; i += 2) points.push({ latitude: c[i], longitude: c[i + 1] })
  return points
}
function directions(from, to, key) {
  const url = new URL('https://apis.map.qq.com/ws/direction/v1/driving/')
  url.searchParams.set('key', key)
  url.searchParams.set('from', from.latitude + ',' + from.longitude)
  url.searchParams.set('to', to.latitude + ',' + to.longitude)
  return new Promise((resolve, reject) => {
    const req = https.get(url, { signal: AbortSignal.timeout(4000) }, (res) => {
      let buffer = ''
      res.setEncoding('utf8')
      res.on('data', (part) => {
        buffer += part
        if (buffer.length > 1048576) req.destroy(Error('response too large'))
      })
      res.on('end', () => {
        try {
          const json = JSON.parse(buffer)
          const route = json.result?.routes?.[0]
          if (json.status !== 0 || !Array.isArray(route?.polyline)) return reject(Error('route'))
          resolve({ points: decodePolyline(route.polyline), meters: Math.round(route.distance || 0) })
        } catch (error) {
          reject(error)
        }
      })
      res.on('error', reject)
    })
    req.on('error', reject)
  })
}
const routeLimitMeters = 100000
async function route(db, uid, input) {
  await member(db, uid)
  check(validPlace(input.from) && validPlace(input.to), '参数不正确', 'INVALID')
  const straight = {
    points: [input.from, input.to].map(({ latitude, longitude }) => ({ latitude, longitude })),
    meters: Math.round(distance(input.from, input.to)),
  }
  const key = process.env.TENCENT_MAP_KEY
  // Trips in this service are local: a far destination gets the straight line, not a paid lookup.
  if (!key || straight.meters > routeLimitMeters) return straight
  await throttle.shared(db, 'route:' + uid, 20, 60000)
  try {
    return await directions(input.from, input.to, key)
  } catch {
    return straight
  }
}
module.exports = { contact, share, shared, sos, nickname, spots, help, route }
