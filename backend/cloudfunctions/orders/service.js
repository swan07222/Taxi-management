// @ts-check
// All repository calls in one invocation use the same transaction.
// No data from the simulator, client identity, price or clock is trusted.
const { leaseMs } = require('./contracts')
const { change, active, newOrder, validPlace, distance, cell } = require('./dispatch')
const { driverFor, requirePapers } = require('./drivers')
const { requireTerms } = require('./terms')
const { check } = require('./errors')
const { estimate, roadFactor, adjustmentInput } = require('./fare')
const { cancelFault, averageRating, stats } = require('./quality')
const { risk } = require('./areas')
const { dayStart } = require('./contracts')
const { rulesAt, rulesFor, options } = require('./config')
const { liveFare, settle } = require('./trips')
const { bumpDriver, bumpPassenger, raise } = require('./scores')

// Abuse limits: one person must not be able to spam every nearby driver.
const CALLS_PER_HOUR = 6
const CANCEL_WINDOW = 30 * 60000
const CANCELS_PER_WINDOW = 3

function place(p, name) {
  const [longitude, latitude] = p.coordinates || [p.longitude, p.latitude]
  return { latitude, longitude, name }
}
function decode(row) {
  check(row, '订单不存在或已结束', 'STATE_CHANGED')
  const {
    _id: id,
    passengerOpenid: passenger,
    pickup,
    pickupAddress,
    destination,
    destinationAddress,
    ...info
  } = row
  return {
    ...info,
    id,
    passenger,
    pickup: place(pickup, pickupAddress),
    destination: destination ? place(destination, destinationAddress) : null,
  }
}
function driverView(d, live) {
  return {
    id: d._id,
    enabled: d.status === 'active' && d.dispatchEnabled !== false,
    online: d.online === true && !d.paused,
    place: live?.location ? place(live.location, '司机位置') : null,
    activeId: d.activeOrderId || '',
  }
}
function result(o) {
  return { id: o.id, status: o.status, createdAt: o.createdAt, expiresAt: o.expiresAt }
}
const recent = (list, since) => (Array.isArray(list) ? list.filter((t) => t > since) : [])
async function finish(repo, o) {
  const passenger = await repo.read('users', o.passenger)
  check(passenger?.activeOrderId === o.id, '乘客订单状态不一致', 'STATE_CHANGED')
  await repo.update('users', o.passenger, { activeOrderId: '' })
  if (o.driverId) {
    const driver = await repo.read('drivers', o.driverId)
    check(driver?.activeOrderId === o.id, '司机订单状态不一致', 'STATE_CHANGED')
    const live = await repo.read('driverPresence', o.driverId)
    await repo.update('drivers', o.driverId, { activeOrderId: '' })
    if (live) await repo.update('driverPresence', o.driverId, { activeOrderId: '' })
  }
}
async function expire(repo, order, now) {
  if (order.status !== 'pending' || order.expiresAt > now) return order
  const next = change(order, 'expire', '', null, now, 0)
  await repo.update('orders', order.id, { status: next.status, expiredAt: now })
  await repo.remove('offers', order.id)
  await finish(repo, order)
  return next
}
async function bookingSettings(repo) {
  const settings = await repo.read('settings', 'default')
  check(
    Number.isFinite(settings?.radiusMeters) && settings.radiusMeters > 0,
    '请检查叫车设置',
    'NOT_CONFIGURED',
  )
  return settings
}

async function create(repo, uid, user, input, now) {
  const { requestId, pickup, destination = null } = input
  check(typeof requestId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(requestId), '请求编号无效', 'INVALID')
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 60) : ''
  // Preserve retry keys across intervening bookings, bounded by the hourly call limit.
  const requests = (user.requests || []).filter((entry) => entry.at > now - 3600000)
  const priorId =
    requests.find((entry) => entry.key === requestId)?.id ||
    (user.lastRequestId === requestId && user.lastOrderId)
  if (priorId) {
    const previous = await repo.read('orders', priorId)
    check(previous?.passengerOpenid === uid, '订单状态已变更', 'STATE_CHANGED')
    return result(await expire(repo, decode(previous), now))
  }
  requireTerms(user)
  if (user.activeOrderId) {
    const current = decode(await repo.read('orders', user.activeOrderId))
    check(!active(await expire(repo, current, now)), '已有进行中的叫车', 'ACTIVE_ORDER')
  }
  if (user.driverId) {
    const driver = await repo.read('drivers', user.driverId)
    check(driver && !driver.activeOrderId && !driver.online, '请先停止接单', 'ACTIVE_ORDER')
  }
  const calls = recent(user.calls, now - 3600000)
  check(calls.length < CALLS_PER_HOUR, '叫车过于频繁，请稍后再试', 'RATE_LIMITED')
  const cancels = recent(user.cancels, now - CANCEL_WINDOW)
  check(cancels.length < CANCELS_PER_WINDOW, '取消次数过多，请 30 分钟后再叫车', 'RATE_LIMITED')
  const settings = await bookingSettings(repo)
  const { orderTimeoutSeconds: timeout } = settings
  check(Number.isInteger(timeout) && timeout > 0, '请检查叫车设置', 'NOT_CONFIGURED')
  const order = newOrder('', uid, pickup, destination, now, timeout)
  const rules = await rulesAt(repo, settings, pickup)
  check(rules.allowed, rules.reason, 'OUT_OF_SERVICE')
  const row = {
    passengerOpenid: uid,
    passengerPhone: user.phone,
    subscribed: input.subscribed === true,
    pickup: repo.point(pickup),
    pickupAddress: pickup.name.trim(),
    status: order.status,
    driverId: '',
    createdAt: now,
    expiresAt: order.expiresAt,
  }
  if (destination) {
    row.destination = repo.point(destination)
    row.destinationAddress = destination.name.trim()
    row.estimateMeters = Math.round(distance(pickup, destination) * roadFactor)
  }
  if (note) row.note = note
  if (rules.area) row.areaId = rules.area._id
  order.id = await repo.insert('orders', row)
  await repo.set('offers', order.id, { cell: cell(pickup), createdAt: now, expiresAt: order.expiresAt })
  const counters = { orders: 0, completed: 0, cancelled: 0, complaints: 0, ...(user.stats || {}) }
  await repo.update('users', uid, {
    activeOrderId: order.id,
    requests: [...requests, { key: requestId, id: order.id, at: now }],
    calls: [...calls, now],
    stats: { ...counters, orders: counters.orders + 1 },
  })
  if (rules.dispatch.mode === 'assign') {
    const { assignNext } = require('./assign')
    await assignNext(
      repo,
      { ...order, passenger: uid, areaId: row.areaId || '', assignTried: [] },
      settings,
      rules.dispatch,
      now,
    )
  }
  return result(order)
}
async function handle(repo, uid, input, clock = Date.now) {
  const user = await repo.read('users', uid)
  check(user && user.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  check(user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
  const { action, id } = input
  if (action === 'create') return create(repo, uid, user, input, clock())
  check(
    ['get', 'accept', 'arrive', 'board', 'complete', 'cancel'].includes(action) &&
      typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 100,
    '参数不正确',
    'INVALID',
  )
  const row = await repo.read('orders', id)
  const o = decode(row)
  const owner = o.passenger === uid
  let driver = null
  let presence = null
  let papers = null
  if (!owner) {
    const record = await driverFor(repo, uid, user)
    if (action === 'accept') presence = await repo.read('driverPresence', record._id)
    driver = driverView(record, presence)
    check(action === 'accept' || o.driverId === driver.id)
    if (action === 'accept') {
      check(!user.activeOrderId && driver.place, '请先更新定位或结束当前订单', 'ACTIVE_ORDER')
      papers = record
    }
  }
  if (action === 'get') {
    const now = clock()
    // A due call needs a fresh, locked check before we release either reservation.
    if (repo.readOnly && o.status === 'pending' && o.expiresAt <= now) return null
    // An assignment that ran out, or a call nobody holds in assignment mode, moves on in a write pass.
    if (o.status === 'pending' && o.expiresAt > now) {
      const { passOn, retryUnassigned } = require('./assign')
      if (o.assignedTo && o.assignedUntil <= now) {
        if (repo.readOnly) return null
        await passOn(repo, o, now)
      } else if (!o.assignedTo && owner) {
        const settings = await repo.read('settings', 'default')
        const { dispatch } = await rulesFor(repo, settings, o.areaId)
        if (dispatch.mode === 'assign') {
          if (repo.readOnly) return null
          await retryUnassigned(repo, o, now)
        }
      }
    }
    const current = await expire(repo, o, now)
    /** @type {import('../../../shared/contracts/orders').Detail} */
    const view = {
      ...result(current),
      pickup: current.pickup,
      destination: current.destination,
      reason: current.reason || '',
      cancelBy: current.cancelBy || '',
      acceptedAt: current.acceptedAt,
      arrivedAt: current.arrivedAt,
      boardedAt: current.boardedAt,
      completedAt: current.completedAt,
    }
    const settings = current.destination || current.boardedAt ? await repo.read('settings', 'default') : null
    const { fare: rule } = settings ? await rulesFor(repo, settings, current.areaId) : { fare: null }
    if (rule && current.estimateMeters > 0)
      view.estimate = {
        meters: current.estimateMeters,
        fare: estimate(rule, current.estimateMeters / roadFactor, current.createdAt).total,
      }
    const inCar = owner || (driver && current.driverId === driver.id)
    if (rule && inCar && current.boardedAt) {
      const fare = liveFare(current, rule, now)
      view.trip = {
        meters: fare.meters,
        seconds: fare.seconds,
        waitSeconds: fare.waitSeconds,
        fare,
        route: Array.isArray(current.route) ? current.route : [],
      }
    }
    if (owner && current.status === 'completed') view.rated = current.rated === true
    if (current.driverId && active(current)) {
      if (owner) {
        const d = await repo.read('drivers', current.driverId)
        check(d?.activeOrderId === id, '司机订单状态已变更', 'STATE_CHANGED')
        const live = await repo.read('driverPresence', current.driverId)
        const s = stats(d.stats)
        view.driver = {
          name: d.name,
          phone: current.privacyNumber || d.phone,
          plate: d.plate,
          model: d.vehicleModel,
          score: Number.isFinite(d.score) ? d.score : 100,
          rating: s.ratingCount ? Math.round(averageRating(s) * 10) / 10 : 0,
          location:
            live?.location && live.lastSeenAt >= now - leaseMs ? place(live.location, '司机位置') : null,
        }
      } else {
        check(driver?.activeId === id, '司机订单状态已变更', 'STATE_CHANGED')
        view.phone = current.privacyNumber || current.passengerPhone
        const passenger = await repo.read('users', current.passenger)
        view.nickname = passenger?.nickname || ''
        view.note = current.note || ''
      }
    }
    return view
  }
  check(!owner || action === 'cancel')
  const accepting = action === 'accept' && o.status === 'pending'
  if (accepting) requireTerms(user)
  if (accepting && input.location && driver) {
    check(
      validPlace(input.location) && distance(driver.place, input.location) < 250,
      '请更新司机定位',
      'OUT_OF_RANGE',
    )
    driver.place = input.location
  }
  // Losing and replayed acceptance attempts don't need to read the global settings.
  const settings = accepting && o.expiresAt > clock() ? await bookingSettings(repo) : null
  const radiusMeters = settings ? settings.radiusMeters : 0
  if (settings && driver) {
    const { dispatch } = await rulesFor(repo, settings, o.areaId)
    if (dispatch.mode === 'assign')
      check(o.assignedTo === driver.id && o.assignedUntil > clock(), '这单已派给其他司机', 'NOT_ASSIGNED')
    else check(!o.assignedTo || o.assignedTo === driver.id, '这单已派给其他司机', 'NOT_ASSIGNED')
    check(!papers?.areaId || !o.areaId || papers.areaId === o.areaId, '不在您的服务区域', 'OUT_OF_RANGE')
  }
  const cancelReasons = action === 'cancel' && !owner ? (await options(repo)).cancelReasons : undefined
  // Acquiring order, driver and presence locks can outlast either deadline.
  const now = clock()
  if (accepting && papers) requirePapers(papers, now)
  if (driver && action === 'accept') driver.online = driver.online && presence?.lastSeenAt >= now - leaseMs
  const next = change(o, action, uid, driver, now, radiusMeters, input.reason, cancelReasons)
  if (next === o) return result(next)
  const changes = {}
  for (const field of [
    'status',
    'driverId',
    'acceptedAt',
    'arrivedAt',
    'boardedAt',
    'completedAt',
    'cancelledAt',
    'expiredAt',
    'cancelBy',
    'reason',
  ]) {
    if (next[field] !== o[field]) changes[field] = next[field]
  }
  if (next.status === 'accepted' && o.status === 'pending') {
    changes.assignedTo = ''
    changes.assignedUntil = null
  }
  if (next.status === 'completed') {
    const { extraReasons } = await options(repo)
    const extras = Array.isArray(input.extras) ? input.extras : []
    const adjustments = extras.map((e) => adjustmentInput(e, 'driver', now, extraReasons))
    check(adjustments.every(Boolean), '附加费填写不正确', 'INVALID')
    const { fare: rule } = await rulesFor(repo, await repo.read('settings', 'default'), o.areaId)
    const all = [...(Array.isArray(o.adjustments) ? o.adjustments : []), ...adjustments]
    changes.adjustments = all
    changes.fare = await settle(repo, next, rule, all, now)
  }
  if (next.status === 'cancelled') changes.fault = cancelFault(next)
  // Commit the delivery request with the reservation, before any external calls.
  const notify =
    action === 'accept' && next.status === 'accepted' && o.subscribed && !!process.env.ACCEPT_TEMPLATE_ID
  if (notify) Object.assign(changes, { notifyPending: true, notifyAt: now, notifyAttempts: 0 })
  if (o.notifyPending && next.status !== 'accepted') changes.notifyPending = false
  await repo.update('orders', id, changes)
  if (o.status === 'pending' && next.status !== 'pending') await repo.remove('offers', id)
  if (!active(next)) await finish(repo, next)
  else if (action === 'accept' && driver) {
    await repo.update('drivers', driver.id, { activeOrderId: id })
    await repo.update('driverPresence', driver.id, { activeOrderId: id })
  }
  if (owner && next.status === 'cancelled')
    await repo.update('users', uid, { cancels: [...recent(user.cancels, now - CANCEL_WINDOW), now] })
  await count(repo, o, next, changes, now)
  if (notify) return { ...result(next), notify: true }
  return result(next)
}
// Driver and passenger counters that feed the service score and the staff views.
async function count(repo, before, next, changes, now) {
  if (next.status === 'accepted' && before.status === 'pending')
    await bumpDriver(repo, next.driverId, (s) => s.accepted++, now)
  if (next.status === 'completed' && before.status !== 'completed') {
    await bumpDriver(repo, next.driverId, (s) => s.completed++, now, { lastTripAt: now })
    await bumpPassenger(repo, next.passenger, (s) => s.completed++)
  }
  if (next.status !== 'cancelled' || before.status === 'cancelled') return
  await bumpPassenger(repo, next.passenger, (s) => s.cancelled++)
  if (changes.fault !== 'driver' || !next.driverId) return
  let today = 0
  await bumpDriver(
    repo,
    next.driverId,
    (s) => {
      s.cancels = [...s.cancels, now].slice(-100)
      today = s.cancels.filter((t) => t >= dayStart(now)).length
    },
    now,
  )
  if (today === risk.driverCancelsPerDay)
    await raise(repo, {
      kind: 'frequentCancel',
      orderId: next.id,
      driverId: next.driverId,
      detail: '司机今日已取消 ' + today + ' 单',
      createdAt: now,
    })
}
module.exports = { handle, place, decode, expire, bookingSettings }
