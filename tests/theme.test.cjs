const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
globalThis.wx = { getStorageSync: () => '', getAppBaseInfo: () => ({ fontSizeSetting: 16 }) }
const display = require('../.test-build/services/display')

test('night follows the clock unless a side was chosen, and unset means automatic', () => {
  assert.equal(display.themePreference(''), 'auto')
  assert.equal(display.themePreference('nonsense'), 'auto')
  assert.equal(display.themePreference('dark'), 'dark')
  for (const hour of [19, 23, 0, 5]) assert.equal(display.driverTheme('auto', hour), 'dark')
  for (const hour of [6, 12, 18]) assert.equal(display.driverTheme('auto', hour), 'light')
  assert.equal(display.driverTheme('light', 22), 'light')
  assert.equal(display.driverTheme('dark', 12), 'dark')
})

test('the night palette only overrides tokens that the day palette defines', () => {
  const css = fs.readFileSync('frontend/miniprogram/app.wxss', 'utf8')
  const page = css.slice(css.indexOf('page {'), css.indexOf('}', css.indexOf('page {')))
  for (const token of Object.keys(display.nightTokens)) assert.ok(page.includes(token + ':'), token)
  assert.equal(display.themeVars(false), '')
  assert.match(display.themeVars(true), /--canvas:#0c0c0e/)
  assert.match(display.pageStyle(true), /--fs-m:\d+px;.*--surface:#1a1a1d/)
  assert.doesNotMatch(display.pageStyle(false), /--surface/)
})

test('the yellow accent and the logo stay in both themes', () => {
  assert.equal(display.nightTokens['--action'], undefined)
  assert.equal(display.nightTokens['--logo-bg'], undefined)
  const css = fs.readFileSync('frontend/miniprogram/app.wxss', 'utf8')
  assert.match(css, /--action: #ffce1f/)
  assert.match(fs.readFileSync('frontend/miniprogram/components/nav-bar/index.wxml', 'utf8'), /flower\.png/)
})
