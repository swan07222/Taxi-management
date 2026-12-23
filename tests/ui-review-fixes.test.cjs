// Problems found by looking at the running screens.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const read = (path) => fs.readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const passenger = read('frontend/miniprogram/pages/passenger/index.wxml')

test('the driver trip card stays at the bottom, so SOS above it is on screen', () => {
  const css = read('frontend/miniprogram/pages/driver/index.wxss')
  // The shared rule sets every margin; the auto margin only works after it.
  assert.ok(css.indexOf('.job { z-index: 1; margin-top: auto; }') > css.indexOf('.shift-panel, .job {'))
})

test('two lists on one console page both load', () => {
  const session = read('frontend/admin/src/lib/session.ts')
  assert.match(session, /queued\.set\(key, \{ task, route \}\)/)
  assert.match(read('frontend/admin/src/lib/list.ts'), /queue: true, key: area/)
})

test('助老模式 keeps large text during the trip and has one call button', () => {
  assert.match(passenger, /class="screen \{\{elder&&phase!=='idle'\?'elder-trip':''\}\}"/)
  assert.match(read('frontend/miniprogram/pages/passenger/index.wxss'), /\.elder-trip \{[^}]*--fs-m: 20px/)
  assert.match(passenger, /<tab-dock[^>]*plain="\{\{elder\}\}"/)
})

test('a rating starts empty and low-rating tags appear only with a low rating', () => {
  const { tagsFor, ratingTags, lowRatingTags } = require('../.test-build/shared/domain/quality')
  assert.deepEqual(tagsFor(0, ratingTags), [])
  assert.ok(!tagsFor(5, ratingTags).some((t) => lowRatingTags.includes(t)))
  assert.deepEqual(tagsFor(2, ratingTags).slice(0, 3), lowRatingTags)
  // A tag staff added is offered either way.
  assert.ok(tagsFor(5, ['免费矿泉水']).length && tagsFor(1, ['免费矿泉水']).length)
  assert.match(read('frontend/miniprogram/pages/passenger/controller.ts'), /stars: 0/)
})

test('联系, 投诉 and 拉黑 are visible after a trip without opening anything', () => {
  const row = passenger.slice(passenger.indexOf('class="row services"'))
  for (const handler of ['callDriver', 'openComplaint', 'blockDriver'])
    assert.ok(row.slice(0, 700).includes('bindtap="' + handler + '"'), handler)
})
