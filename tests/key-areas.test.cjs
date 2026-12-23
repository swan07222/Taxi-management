const test = require('node:test')
const assert = require('node:assert/strict')
const { locate } = require('../.test-build/strict/shared/domain/areas')
const { serves } = require('../.test-build/strict/shared/domain/dispatch')
const { currentScore, stats } = require('../.test-build/strict/shared/domain/quality')
const { boundary } = require('../frontend/admin/src/lib/polygon.ts')

const area = (_id, kind, size) => ({
  _id,
  name: _id,
  kind,
  enabled: true,
  polygon: [
    [-size, -size],
    [size, -size],
    [size, size],
    [-size, size],
  ],
})
const at = (longitude) => ({ longitude, latitude: 0 })

test('a pickup in a key area belongs to the city around it', () => {
  const city = area('city', 'city', 2)
  const key = area('station', 'key', 1)
  const ids = (point, areas) => {
    const { allowed, area, zone } = locate(point, areas)
    return [allowed, area?._id, zone?._id]
  }
  assert.deepEqual(ids(at(0), [key, city]), [true, 'city', 'station'])
  assert.deepEqual(ids(at(1.5), [key, city]), [true, 'city', undefined])
  // Without city boundaries a key area stands on its own; outside every city there is no service.
  assert.deepEqual(ids(at(0), [key]), [true, 'station', undefined])
  assert.deepEqual(ids(at(3), [key, city]), [false, undefined, undefined])
  assert.equal(locate(at(0), [key, city, area('closed', 'blocked', 1)]).allowed, false)
})

test('drivers of the city, of the key area or without an area can take a key area call', () => {
  const call = { areaId: 'city', zoneId: 'station' }
  assert.deepEqual(
    ['city', 'station', '', undefined, 'other'].map((id) => serves(id, call)),
    [true, true, true, true, false],
  )
  assert.equal(serves('station', { areaId: 'city' }), false)
  assert.equal(serves('other', {}), true)
})

test('a shown score recovers as cancellations age, without waiting for the next trip', () => {
  const now = Date.now()
  const day = 86400000
  const s = { ...stats(null), accepted: 20, completed: 20, cancels: [now, now, now] }
  const driver = { stats: s, score: 1 }
  assert.ok(currentScore(driver, now + 31 * day) > currentScore(driver, now))
  assert.equal(currentScore({ score: 88 }, now), 88)
  assert.equal(currentScore({}, now), 100)
})

test('a boundary with a mistyped line is reported, never quietly reshaped', () => {
  assert.deepEqual(boundary('129.5,42.9\n\n 129.55，42.9 \n129.55 42.85\n'), {
    points: [
      [129.5, 42.9],
      [129.55, 42.9],
      [129.55, 42.85],
    ],
    invalid: [],
  })
  assert.deepEqual(boundary('129.5\n129.5,4x\n129.5,42.9,1\n42.9,129.5\n129.5,\n129.5,42.9'), {
    points: [[129.5, 42.9]],
    invalid: [1, 2, 3, 4, 5],
  })
})
