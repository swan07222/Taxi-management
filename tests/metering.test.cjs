process.env.TERMS_VERSION = 'v1'
const test = require('node:test'),
  assert = require('node:assert/strict')
const { handle } = require('../backend/cloudfunctions/orders/booking/service')
const { extend, trackLimit, trackMeters, maxSpeed } = require('../backend/cloudfunctions/orders/shared/areas')
const { defaultFareRule, maxExtraTotal } = require('../backend/cloudfunctions/orders/shared/fare')
const { record, liveFare, settle } = require('../backend/cloudfunctions/orders/booking/trips')

// About 111 m per 0.001 degree of latitude.
const at = (i, step = 0.001) => ({ latitude: 42 + i * step, longitude: 129 })
const sum = (fare) => fare.lines.reduce((s, l) => s + l.amount, 0)

test('extend drops a point that implies more than the top speed and keeps plausible ones', () => {
  const track = extend([], at(0), 0)
  // 1.1 km in 10 s is about 400 km/h.
  assert.equal(extend(track, at(10), 10000), track)
  // The same 1.1 km in 60 s is 67 km/h.
  assert.equal(extend(track, at(10), 60000).length, 2)
  // A large jump with no time between reports.
  assert.equal(extend(track, at(3), 0), track)
  // Small jitter within the slack still moves the car.
  assert.equal(extend(track, at(0.5), 0).length, 2)
})

test('extend ignores a duplicate report and one stamped before the last point', () => {
  const track = extend(extend([], at(0), 0), at(1), 30000)
  // The same position again adds nothing.
  assert.equal(extend(track, at(1), 40000), track)
  // A report that lost the race for the order lock arrives with an older time.
  assert.equal(extend(track, at(1.5), 20000), track)
  const next = extend(track, at(2), 60000)
  assert.equal(next.length, 3)
  assert.ok(next.every((p, i) => i === 0 || p[2] >= next[i - 1][2]))
})

function tripRepo(order) {
  const alerts = []
  return {
    alerts,
    order,
    read: async () => null,
    async update(table, id, patch) {
      assert.equal(table, 'orders')
      Object.assign(order, patch)
    },
    async insert(table, row) {
      alerts.push(row)
      return 'a' + alerts.length
    },
  }
}

test('record computes each new leg once and keeps its fractional metres', async (t) => {
  const order = { id: 'trip', status: 'riding', route: [[129, 42, 0]], tripMeters: 12.5 }
  const repo = tripRepo(order)
  const arcs = t.mock.method(Math, 'asin')
  await record(repo, order, at(1), 10000)
  assert.equal(order.route.length, 2)
  assert.ok(Math.abs(order.tripMeters - 123.694927) < 0.00001)
  assert.equal(arcs.mock.callCount(), 1)
})

test('the running distance never drops when a long route is thinned, and neither does the fare', async () => {
  const start = Date.parse('2026-01-01T12:00:00+08:00')
  const order = { id: 'o1', status: 'riding', boardedAt: start, route: [], fareRule: defaultFareRule }
  const repo = tripRepo(order)
  let meters = 0
  let total = 0
  let thinned = false
  // One 111 m leg every 10 s (40 km/h), well past the route limit.
  for (let i = 0; i < trackLimit + 500; i++) {
    const now = start + i * 10000
    const before = order.route.length
    await record(repo, order, at(i), now)
    if (order.route.length < before) thinned = true
    assert.ok(order.tripMeters >= meters, 'running distance is monotonic')
    meters = order.tripMeters
    const fare = liveFare(order, defaultFareRule, now)
    assert.ok(fare.total >= total, 'the live fare never decreases')
    total = fare.total
  }
  assert.ok(thinned, 'the route was thinned')
  assert.ok(order.route.length <= trackLimit)
  const driven = trackMeters([
    [129, 42, 0],
    [129, 42 + (trackLimit + 499) * 0.001, 0],
  ])
  assert.ok(Math.abs(order.tripMeters - driven) < 50, 'bills the distance driven')
  assert.ok(trackMeters(order.route) <= order.tripMeters)
})

test('orders metered before the running distance fall back to the route', async () => {
  const route = [
    [129, 42, 0],
    [129, 42.01, 600000],
  ]
  const order = { id: 'o1', status: 'riding', boardedAt: 1, route }
  const fare = liveFare(order, defaultFareRule, 600000)
  assert.equal(fare.meters, trackMeters(route))
  const repo = tripRepo(order)
  await record(repo, order, { latitude: 42.011, longitude: 129 }, 660000)
  assert.ok(Math.abs(order.tripMeters - trackMeters(order.route)) <= 1)
})

test('billed distance is capped at the riding time at the top plausible speed', () => {
  const order = { status: 'riding', boardedAt: 1, tripMeters: 500000, route: [] }
  assert.equal(liveFare(order, defaultFareRule, 60001).meters, Math.round(60 * maxSpeed))
})

test('a route far longer than the straight line raises a detour alert without a destination', async () => {
  // Out 5.5 km and back to 300 m from the pickup.
  const route = [
    [129, 42, 0],
    [129, 42.05, 600000],
    [129, 42.003, 1200000],
  ]
  const order = {
    id: 'o1',
    status: 'riding',
    boardedAt: 1,
    pickup: { latitude: 42, longitude: 129 },
    route,
    tripMeters: trackMeters(route),
  }
  const repo = tripRepo(order)
  await settle(repo, order, defaultFareRule, [], 1200000)
  assert.equal(repo.alerts.length, 1)
  assert.equal(repo.alerts[0].kind, 'detour')
  // A direct trip raises nothing.
  const direct = { ...order, route: route.slice(0, 2), tripMeters: trackMeters(route.slice(0, 2)) }
  const quiet = tripRepo(direct)
  await settle(quiet, direct, defaultFareRule, [], 1200000)
  assert.equal(quiet.alerts.length, 0)
})

// A booking through the orders service, with a single-attempt in-memory repository.
function fixture() {
  const data = {
    settings: { default: { radiusMeters: 2500, orderTimeoutSeconds: 300 } },
    users: {},
    orders: {},
    driverPresence: { d1: { lastSeenAt: 100, location: at(0), activeOrderId: '' } },
    drivers: {
      d1: { _id: 'd1', status: 'active', boundOpenid: 'd1', phone: 'd1', online: true, lastSeenAt: 100 },
    },
    offers: {},
    driverBlocks: {},
    alerts: {},
  }
  for (const id of ['r1', 'd1'])
    data.users[id] = {
      role: id === 'd1' ? 'driver' : 'passenger',
      termsVersion: 'v1',
      acceptedAt: 1,
      phone: id,
      status: 'active',
      driverId: id === 'd1' ? id : '',
    }
  const repo = {
    point: ({ latitude, longitude }) => ({ latitude, longitude }),
    read: async (table, id) => structuredClone(data[table][id] ?? null),
    update: async (table, id, patch) => Object.assign(data[table][id], patch),
    set: async (table, id, row) => {
      data[table][id] = { ...row, _id: id }
    },
    remove: async (table, id) => {
      delete data[table][id]
    },
    insert: async (table, row) => {
      const id = table[0] + Object.keys(data[table]).length
      data[table][id] = { ...row, _id: id }
      return id
    },
  }
  const send = (uid, event, now = 100) => handle(repo, uid, event, () => now)
  async function ride() {
    const { id } = await send('r1', {
      action: 'create',
      requestId: 'metering-1',
      pickup: { ...at(0), name: '广场' },
      destination: { ...at(30), name: '车站' },
    })
    await send('d1', { action: 'accept', id, location: { ...at(0), name: '司机' } })
    await send('d1', { action: 'arrive', id, location: { ...at(0), name: '司机' } }, 500)
    await send('d1', { action: 'board', id }, 1000)
    return id
  }
  return { data, send, ride }
}

test('the fare rule saved at booking prices the trip after staff change the rules', async () => {
  const { data, send, ride } = fixture()
  const id = await ride()
  assert.deepEqual(data.orders[id].fareRule, defaultFareRule)
  data.settings.default.fare = { ...defaultFareRule, base: 5000, perKm: 1000 }
  data.orders[id].tripMeters = 6000
  const live = await send('r1', { action: 'get', id }, 601000)
  assert.equal(live.trip.fare.lines[0].amount, defaultFareRule.base)
  await send('d1', { action: 'complete', id }, 601000)
  const fare = data.orders[id].fare
  assert.equal(fare.lines.find((l) => l.kind === 'base').amount, defaultFareRule.base)
  assert.equal(fare.lines.find((l) => l.kind === 'distance').amount, 3 * defaultFareRule.perKm)
  assert.equal(sum(fare), fare.total)
})

test('orders without a saved rule are priced by the current rules', async () => {
  const { data, send, ride } = fixture()
  const id = await ride()
  delete data.orders[id].fareRule
  data.settings.default.fare = { ...defaultFareRule, base: 5000 }
  await send('d1', { action: 'complete', id }, 2000)
  assert.equal(data.orders[id].fare.lines[0].amount, 5000)
})

test('driver extras are capped per trip and shown to the passenger as separate lines', async () => {
  const { data, send, ride } = fixture()
  const id = await ride()
  const over = [
    { amount: 6000, reason: '过路费' },
    { amount: 4001, reason: '停车费' },
  ]
  await assert.rejects(send('d1', { action: 'complete', id, extras: over }, 2000), { code: 'INVALID' })
  await assert.rejects(
    send('d1', { action: 'complete', id, extras: [{ amount: maxExtraTotal + 1, reason: '过路费' }] }, 2000),
    { code: 'INVALID' },
  )
  const extras = [
    { amount: 6000, reason: '过路费' },
    { amount: 4000, reason: '停车费' },
  ]
  await send('d1', { action: 'complete', id, extras }, 2000)
  const view = await send('r1', { action: 'get', id }, 3000)
  const lines = view.trip.fare.lines.filter((l) => l.kind === 'extra')
  assert.deepEqual(
    lines.map((l) => [l.label, l.amount]),
    [
      ['附加费（过路费）', 6000],
      ['附加费（停车费）', 4000],
    ],
  )
  assert.equal(sum(view.trip.fare), view.trip.fare.total)
  assert.ok(Object.values(data.alerts).some((a) => a.kind === 'fareChange'))
})

test('staff closing an overdue trip price it by the saved rule, the running distance and the speed cap', async () => {
  const { closeTrip } = require('../backend/cloudfunctions/admin/trips/risk')
  const boardedAt = Date.now() - 5 * 3600000
  const saved = { ...defaultFareRule, perKm: defaultFareRule.perKm * 2 }
  const rows = {
    orders: {
      o1: {
        _id: 'o1',
        status: 'riding',
        boardedAt,
        fareRule: saved,
        // The route was thinned to two points; the running distance is the real one.
        route: [
          [129, 42, boardedAt],
          [129, 42.01, boardedAt + 600000],
        ],
        tripMeters: 9000,
      },
    },
    settings: { default: { fare: { ...defaultFareRule, perKm: 1 } } },
  }
  const tx = {
    read: async (t, id) => rows[t]?.[id] || null,
    update: async (t, id, patch) => Object.assign(rows[t][id], patch),
  }
  await closeTrip(tx, { id: 'o1', reason: '乘客已下车' }, { _id: 'a', canResolveOrders: true }, null)
  const order = rows.orders.o1
  assert.equal(order.status, 'completed')
  const distance = order.fare.lines.find((l) => l.kind === 'distance')
  const expected = liveFare(
    { ...order, completedAt: boardedAt + 600000, fare: undefined },
    defaultFareRule,
    0,
  )
  assert.equal(order.fare.total, expected.total)
  assert.ok(distance, 'a distance line')
  // A running distance beyond what the riding time allows is capped.
  rows.orders.o2 = { ...rows.orders.o1, _id: 'o2', status: 'riding', fare: undefined, tripMeters: 900000 }
  await closeTrip(tx, { id: 'o2', reason: '乘客已下车' }, { _id: 'a', canResolveOrders: true }, null)
  const capped = liveFare(
    { ...rows.orders.o2, completedAt: boardedAt + 600000, fare: undefined, tripMeters: 600 * maxSpeed },
    defaultFareRule,
    0,
  )
  assert.equal(rows.orders.o2.fare.total, capped.total)
})
