const test = require('node:test')
const assert = require('node:assert/strict')
const { display } = require('../frontend/admin/src/columns.ts')

test('table and spreadsheet timestamps keep the existing Chinese date and time format', () => {
  for (const createdAt of [0, 1, Date.UTC(2026, 0, 1, 15, 59, 59), Date.UTC(2026, 0, 1, 16)]) {
    const expected = new Date(createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    assert.equal(display({ createdAt }, 'createdAt'), expected)
  }
  assert.equal(display({}, 'createdAt'), '—')
  assert.equal(display({ status: 'pending' }, 'status', 'drivers'), '待审核')
  assert.equal(display({ status: 'pending' }, 'status', 'orders'), '等待接单')
})
