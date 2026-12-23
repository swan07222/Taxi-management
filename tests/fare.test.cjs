const test = require('node:test'),
  assert = require('node:assert/strict')
const {
  computeFare,
  isNight,
  defaultFareRule: rule,
  adjustmentInput,
  yuan,
  maxExtra,
  maxExtraTotal,
  driverExtras,
} = require('../backend/cloudfunctions/orders/shared/fare')
const at = (iso) => Date.parse(iso)
const trip = (over = {}) => ({
  meters: 0,
  seconds: 0,
  waitSeconds: 0,
  startedAt: at('2026-01-01T12:00:00+08:00'),
  ...over,
})
const sum = (fare) => fare.lines.reduce((s, l) => s + l.amount, 0)

test('base fare covers the base distance; distance and duration are charged in whole fen', () => {
  assert.equal(computeFare(rule, trip({ meters: 3000 })).total, 800)
  const f = computeFare(rule, trip({ meters: 4500, seconds: 600 }))
  assert.deepEqual(
    f.lines.map((l) => [l.kind, l.amount]),
    [
      ['base', 800],
      ['distance', 300],
      ['duration', 300],
    ],
  )
  assert.equal(f.total, 1400)
  assert.ok(Number.isInteger(computeFare(rule, trip({ meters: 3333, seconds: 77 })).total))
})
test('waiting is charged per started minute after the free minutes', () => {
  assert.equal(computeFare(rule, trip({ waitSeconds: 180 })).total, 800)
  assert.equal(computeFare(rule, trip({ waitSeconds: 181 })).total, 850)
})
test('night surcharge uses China time at the start and end boundaries and across midnight', () => {
  assert.equal(isNight(rule, at('2026-01-01T22:59:59+08:00')), false)
  assert.equal(isNight(rule, at('2026-01-01T23:00:00+08:00')), true)
  assert.equal(isNight(rule, at('2026-01-02T00:00:00+08:00')), true)
  assert.equal(isNight(rule, at('2026-01-02T04:59:59+08:00')), true)
  assert.equal(isNight(rule, at('2026-01-02T05:00:00+08:00')), false)
  const f = computeFare(rule, trip({ startedAt: at('2026-01-02T00:00:00+08:00') }))
  assert.equal(f.total, 960)
  assert.equal(f.lines.at(-1).kind, 'night')
})
test('invalid measures never produce negative or fractional charges', () => {
  const f = computeFare(rule, trip({ meters: -5, seconds: NaN, waitSeconds: -1 }))
  assert.equal(f.total, 800)
})
test('fare lines always sum to the total, even when a staff reduction exceeds the fare', () => {
  const adj = { amount: -100000, reason: '全额减免', by: 'admin', at: 1 }
  const f = computeFare(rule, trip(), [adj])
  assert.equal(f.total, 0)
  assert.equal(sum(f), f.total)
  const mixed = computeFare(rule, trip(), [adj, { amount: 500, reason: '过路费', by: 'driver', at: 1 }])
  assert.equal(mixed.total, 0)
  assert.equal(sum(mixed), 0)
  const partial = computeFare(rule, trip({ meters: 9000 }), [{ ...adj, amount: -500 }])
  assert.equal(partial.total, 1500)
  assert.equal(sum(partial), 1500)
})
test('adjustment input enforces role limits and formats yuan', () => {
  assert.equal(adjustmentInput({ amount: 500, reason: '过路费' }, 'driver', 1).amount, 500)
  assert.equal(adjustmentInput({ amount: 500, reason: '随便' }, 'driver', 1), null)
  assert.equal(adjustmentInput({ amount: 20001, reason: '过路费' }, 'driver', 1), null)
  assert.equal(adjustmentInput({ amount: -300, reason: '补偿' }, 'admin', 1).amount, -300)
  assert.equal(adjustmentInput({ amount: 1.5, reason: '补偿' }, 'admin', 1), null)
  assert.equal(yuan(-5), '-0.05')
})
test('one driver extra never exceeds the per-trip cap and only driver extras count toward it', () => {
  assert.equal(maxExtraTotal, 10000)
  assert.ok(maxExtra <= maxExtraTotal)
  assert.equal(adjustmentInput({ amount: maxExtraTotal + 1, reason: '过路费' }, 'driver', 1), null)
  const list = [
    { amount: 6000, reason: '过路费', by: 'driver', at: 1 },
    { amount: 4000, reason: '停车费', by: 'driver', at: 1 },
    { amount: -2000, reason: '补偿', by: 'admin', at: 1 },
  ]
  assert.equal(driverExtras(list), 10000)
  const f = computeFare(rule, trip({ meters: 5000 }), list)
  assert.deepEqual(
    f.lines.filter((l) => l.kind === 'extra').map((l) => l.amount),
    [6000, 4000],
  )
  assert.equal(sum(f), f.total)
})
