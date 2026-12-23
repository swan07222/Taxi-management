const test = require('node:test')
const assert = require('node:assert/strict')
const { display } = require('../frontend/admin/src/lib/columns.ts')
const { sosChanges } = require('../frontend/admin/src/lib/pending.ts')

test('SOS refresh distinguishes reordering, acknowledgements, re-escalation and count-only replies', () => {
  const counts = { pending: 0, alerts: 500, sos: 500 }
  const ids = Array.from({ length: 500 }, (_, i) => i + ':0')
  const previous = { ...counts, unacknowledged: ids }
  const compare = (unacknowledged) => sosChanges(previous, { ...counts, unacknowledged })
  assert.deepEqual(compare(ids.toReversed()), { alarm: false, refresh: false })
  assert.deepEqual(compare(ids.slice(1)), { alarm: false, refresh: true })
  assert.deepEqual(compare(ids.with(499, '499:1')), { alarm: true, refresh: true })
  assert.deepEqual(sosChanges(undefined, counts), { alarm: true, refresh: false })
  assert.deepEqual(compare(undefined), { alarm: false, refresh: false })
  assert.throws(() => compare([null]), /待处理数量无效/)
  assert.throws(() => sosChanges(previous, { ...counts, sos: -1 }), /待处理数量无效/)
})

test('table and spreadsheet timestamps keep the existing Chinese date and time format', () => {
  for (const createdAt of [0, 1, Date.UTC(2026, 0, 1, 15, 59, 59), Date.UTC(2026, 0, 1, 16)]) {
    const expected = new Date(createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    assert.equal(display({ createdAt }, 'createdAt'), expected)
  }
  assert.equal(display({}, 'createdAt'), '—')
  assert.equal(display({ status: 'pending' }, 'status', 'drivers'), '待审核')
  assert.equal(display({ status: 'pending' }, 'status', 'orders'), '等待接单')
})
