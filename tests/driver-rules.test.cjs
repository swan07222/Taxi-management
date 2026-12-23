const test = require('node:test')
const assert = require('node:assert/strict')
const rules = require('../.test-build/pages/driver/rules')

test('driver phase follows the active order first, then duty and break', () => {
  const order = (status) => ({ status })
  assert.equal(rules.phaseOf(order('accepted'), true, false), 'enRoute')
  assert.equal(rules.phaseOf(order('arrived'), true, true), 'waiting')
  assert.equal(rules.phaseOf(order('riding'), false, false), 'riding')
  // An ended order no longer decides the phase.
  for (const status of ['completed', 'cancelled', 'expired']) {
    assert.equal(rules.phaseOf(order(status), true, false), 'listening')
    assert.equal(rules.phaseOf(order(status), false, false), 'offline')
  }
  assert.equal(rules.phaseOf(null, true, true), 'paused')
})

test('the ended-trip notice names who ended it', () => {
  assert.equal(rules.endedNotice({ status: 'cancelled', cancelBy: 'admin' }), '平台已结束本次叫车')
  assert.equal(rules.endedNotice({ status: 'cancelled', cancelBy: 'passenger' }), '乘客已取消叫车')
  assert.equal(rules.endedNotice({ status: 'completed' }), '订单已结束')
})

test('off route means farther than 300 m from the planned road, or no plan at all', () => {
  const here = { name: '', latitude: 42, longitude: 129 }
  // About 111 m per 0.001 degree of latitude.
  const near = [{ latitude: 42.0025, longitude: 129 }]
  const far = [
    { latitude: 42.003, longitude: 129 },
    { latitude: 42.01, longitude: 129 },
  ]
  assert.equal(rules.offRoute(here, []), true)
  assert.equal(rules.offRoute(here, near), false)
  assert.equal(rules.offRoute(here, far), true)
  assert.equal(rules.offRoute(here, [...far, ...near]), false)
  // Points on a straight road can be kilometres apart: the road between them counts.
  const straight = (longitude) => [
    { latitude: 41.98, longitude },
    { latitude: 42.02, longitude },
  ]
  assert.equal(rules.offRoute(here, straight(129.001)), false)
  assert.equal(rules.offRoute(here, straight(129.006)), true)
})

test('offers that expire at or before the receive time are dropped', () => {
  const offers = [
    { id: 'a', expiresAt: 999 },
    { id: 'b', expiresAt: 1000 },
    { id: 'c', expiresAt: 1001 },
  ]
  assert.deepEqual(
    rules.openOffers(offers, 1000).map((o) => o.id),
    ['c'],
  )
})

test('a break of 20 minutes or more restarts the fatigue clock', () => {
  const at = 100 * 60000
  assert.equal(rules.restedSince(at - 20 * 60000, at), true)
  assert.equal(rules.restedSince(at - 20 * 60000 + 1, at), false)
  // No recorded break counts as rested.
  assert.equal(rules.restedSince(0, at), true)
  assert.equal(rules.restedSince(undefined, at), true)
})

test('a failed refresh is classified before the page reacts', () => {
  const state = { hasOrder: false, listening: true, outdated: false }
  assert.deepEqual(rules.refreshFailure('FORBIDDEN', { ...state, hasOrder: true }), { kind: 'reassigned' })
  assert.deepEqual(rules.refreshFailure('NETWORK', { ...state, outdated: true }), { kind: 'ignore' })
  assert.deepEqual(rules.refreshFailure('STATE_CHANGED', state), { kind: 'show', retry: true, leave: '' })
  assert.equal(rules.refreshFailure('TERMS_REQUIRED', state).leave, '/pages/entry/index')
  assert.equal(rules.refreshFailure('DRIVER_REVOKED', state).leave, '/pages/passenger/index')
})
