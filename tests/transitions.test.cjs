const test = require('node:test'),
  assert = require('node:assert/strict')
const {
  change,
  eligible,
  dispatchRadius,
  distance,
} = require('../backend/cloudfunctions/orders/shared/dispatch')
const NOW = 1_000_000
const place = { name: 'a', latitude: 42, longitude: 129 }
const order = (status, extra = {}) => ({
  id: 'o1',
  passenger: 'p',
  pickup: place,
  status,
  driverId: status === 'pending' || status === 'expired' ? '' : 'd',
  expiresAt: NOW + 60000,
  ...extra,
})
const driver = (activeId) => ({
  id: 'd',
  name: 'd',
  phone: '',
  plate: '',
  model: '',
  place,
  online: true,
  enabled: true,
  activeId,
})
const actors = {
  passenger: ['p', null],
  assigned: ['u-d', (o) => driver(o.id)],
  otherDriver: ['u-x', () => ({ ...driver(''), id: 'x' })],
}
const events = ['accept', 'arrive', 'board', 'complete', 'cancel']
const statuses = ['pending', 'accepted', 'arrived', 'riding', 'completed', 'cancelled', 'expired']
// Expected next status for each state, event and actor. null means the transition is refused.
const allowed = {
  'pending accept otherDriver': 'accepted',
  'pending cancel passenger': 'cancelled',
  'accepted arrive assigned': 'arrived',
  'accepted cancel passenger': 'cancelled',
  'accepted cancel assigned': 'cancelled',
  'arrived board assigned': 'riding',
  'arrived cancel passenger': 'cancelled',
  'arrived cancel assigned': 'cancelled',
  'riding complete assigned': 'completed',
}
// Repeated taps on the same step return the order unchanged.
const idempotent = new Set([
  'accepted accept assigned',
  'arrived accept assigned',
  'arrived arrive assigned',
  'riding accept assigned',
  'riding board assigned',
  'completed complete assigned',
])
test('every state, event and actor follows the transition table', () => {
  let cells = 0
  for (const status of statuses)
    for (const event of events)
      for (const [name, [uid, make]] of Object.entries(actors)) {
        const o = order(status, status === 'cancelled' ? { cancelBy: 'passenger' } : {})
        const d = make ? make(o) : null
        const key = `${status} ${event} ${name}`
        const run = () => change(o, event, uid === 'p' ? 'p' : uid, d, NOW, 2500, '车辆故障')
        cells++
        if (allowed[key]) assert.equal(run().status, allowed[key], key)
        else if (idempotent.has(key)) assert.equal(run(), o, key)
        else if (key === 'pending accept assigned') continue
        else if (status === 'cancelled' && event === 'cancel' && name === 'passenger')
          assert.equal(run(), o, key)
        else assert.throws(run, undefined, key)
      }
  assert.equal(cells, 7 * 5 * 3)
})
test('arrival is confirmed only near the pickup, and boarding only after arrival', () => {
  const far = { ...driver('o1'), place: { name: '', latitude: 42.01, longitude: 129 } }
  assert.throws(() => change(order('accepted'), 'arrive', 'u-d', far, NOW, 2500), { code: 'OUT_OF_RANGE' })
  const near = { ...driver('o1'), place: { name: '', latitude: 42.002, longitude: 129 } }
  assert.equal(change(order('accepted'), 'arrive', 'u-d', near, NOW, 2500).status, 'arrived')
  const unknown = { ...driver('o1'), place: undefined }
  assert.throws(() => change(order('accepted'), 'arrive', 'u-d', unknown, NOW, 2500), {
    code: 'OUT_OF_RANGE',
  })
  assert.throws(() => change(order('accepted'), 'board', 'u-d', driver('o1'), NOW, 2500))
})
test('a passenger cancel keeps only a listed reason', () => {
  const listed = change(order('accepted'), 'cancel', 'p', null, NOW, 2500, '叫错地点')
  assert.equal(listed.reason, '叫错地点')
  const other = change(order('accepted'), 'cancel', 'p', null, NOW, 2500, '随便写的')
  assert.equal(other.reason, '乘客取消')
})
test('a pending call past its deadline expires whatever the event', () => {
  const o = order('pending', { expiresAt: NOW })
  assert.equal(change(o, 'accept', 'u-x', { ...driver(''), id: 'x' }, NOW, 2500).status, 'expired')
  assert.equal(change(o, 'cancel', 'p', null, NOW, 2500).status, 'expired')
})
test('a driver cancel needs a listed reason, and a riding order cannot be cancelled', () => {
  const o = order('accepted')
  assert.throws(() => change(o, 'cancel', 'u-d', driver(o.id), NOW, 2500, '随便'))
  assert.equal(change(o, 'cancel', 'u-d', driver(o.id), NOW, 2500, '车辆故障').cancelBy, 'driver')
  assert.throws(() => change(order('riding'), 'cancel', 'p', null, NOW, 2500), /行程中/)
})
test('a passenger cannot accept their own call', () => {
  assert.throws(() => change(order('pending'), 'accept', 'p', { ...driver(''), id: 'p' }, NOW, 2500))
})
test('eligibility is inclusive at the radius, capped at 2,500 m, and excludes offline, busy or disabled drivers', () => {
  const at = (m) => ({ ...place, latitude: place.latitude + m / 111194.9266 })
  const d = driver('')
  assert.equal(dispatchRadius(9999), 2500)
  assert.equal(dispatchRadius(0), 0)
  assert.equal(dispatchRadius(NaN), 0)
  const edge = distance(at(2400), place)
  assert.equal(eligible({ ...d, place: at(2400) }, place, edge), true)
  assert.equal(eligible({ ...d, place: at(2400) }, place, edge - 1), false)
  assert.equal(eligible({ ...d, place: at(2490) }, place, 9999), true)
  assert.equal(eligible({ ...d, place: at(2510) }, place, 9999), false)
  assert.equal(eligible({ ...d, place: at(2600) }, place, 9999), false)
  for (const bad of [{ online: false }, { enabled: false }, { activeId: 'z' }])
    assert.equal(eligible({ ...d, ...bad }, place, 2500), false)
})
