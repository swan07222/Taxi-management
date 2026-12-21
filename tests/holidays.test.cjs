const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { holidayAt, untilBeijingMidnight } = require('../.test-build/shared/domain/holidays')

const at = (date) => Date.parse(date + 'T00:00:00+08:00')
const festival = (date) => holidayAt(at(date))?.id

test('festival dates resolve distinct packaged scenes and Chinese greetings', () => {
  const scenes = {
    '01-01': 'new-year',
    '01-26': 'laba',
    '02-16': 'eve',
    '02-17': 'spring',
    '03-03': 'lantern',
    '03-08': 'women',
    '04-05': 'qingming',
    '05-01': 'labour',
    '06-01': 'children',
    '06-19': 'dragon',
    '08-19': 'qixi',
    '09-10': 'teachers',
    '09-25': 'moon',
    '10-01': 'national',
    '10-18': 'ninth',
    '12-22': 'winter',
  }
  const files = new Set()
  for (const [date, id] of Object.entries(scenes)) {
    const scene = holidayAt(at('2026-' + date))
    assert.equal(scene.id, id)
    assert.match(scene.greeting, /[\u4e00-\u9fff]/)
    files.add(id + '.jpg')
  }
  assert.equal(files.size, 16)
  assert.deepEqual(new Set(fs.readdirSync('shared/assets/holidays')), files)
})

test('Beijing midnight starts and ends a scene regardless of device time zone', () => {
  const midnight = Date.parse('2027-02-05T16:00:00Z')
  assert.equal(untilBeijingMidnight(midnight - 1), 1)
  assert.equal(untilBeijingMidnight(midnight), 86400000)
  assert.equal(holidayAt(midnight - 1).id, 'eve')
  assert.equal(holidayAt(midnight).id, 'spring')
  assert.equal(festival('2027-02-12'), 'spring')
  assert.equal(festival('2027-02-13'), undefined)
  assert.equal(festival('2027-02-20'), 'lantern')
  assert.equal(festival('2025-02-01'), 'spring')
  assert.equal(festival('2030-02-03'), 'spring')
  assert.equal(festival('2037-02-03'), undefined)
  assert.equal(festival('2037-10-01'), 'national')
  assert.equal(holidayAt(NaN), null)
})

test('leap months do not replay a holiday and one-day events override longer windows', () => {
  assert.equal(festival('2028-05-28'), 'dragon')
  assert.equal(festival('2028-06-27'), undefined)
  assert.equal(festival('2028-10-02'), 'national')
  assert.equal(festival('2028-10-03'), 'moon')
  assert.equal(festival('2028-10-04'), 'national')
  assert.equal(festival('2028-10-08'), undefined)
  assert.equal(festival('2031-10-01'), 'moon')
})
