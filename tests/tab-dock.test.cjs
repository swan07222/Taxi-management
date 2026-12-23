const test = require('node:test')
const assert = require('node:assert/strict')

test('bottom navigation keeps the current map alive and opens the correct role’s history and service', () => {
  let dock
  const actions = []
  globalThis.Component = (component) => {
    dock = component
  }
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    navigateTo: ({ url }) => actions.push(['push', url]),
    redirectTo: ({ url }) => actions.push(['replace', url]),
    navigateBack: ({ delta }) => actions.push(['back', delta]),
    reLaunch: ({ url }) => actions.push(['relaunch', url]),
  }
  globalThis.getCurrentPages = () => [
    { route: 'pages/driver/index' },
    { route: 'pages/account/index', options: {} },
    { route: 'pages/account/index', options: { page: 'jobs' } },
    { route: 'pages/center/index' },
  ]
  require('../.test-build/components/tab-dock/index')
  const tap = (driver, active, to) =>
    dock.methods.go.call({ data: { driver, active } }, { currentTarget: { dataset: { to } } })
  tap(false, 'home', 'home')
  tap(false, 'home', 'trips')
  tap(false, 'trips', 'service')
  tap(false, 'service', 'me')
  tap(true, 'home', 'trips')
  tap(true, 'service', 'trips')
  tap(true, 'trips', 'service')
  tap(true, 'service', 'home')
  tap(false, 'me', 'home')
  assert.deepEqual(actions, [
    ['push', '/pages/account/index?page=history'],
    ['replace', '/pages/feed/index'],
    // 我的 is already open two pages below, so go back to it.
    ['back', 2],
    ['push', '/pages/account/index?page=jobs'],
    ['back', 1],
    ['replace', '/pages/center/index'],
    ['back', 3],
    ['relaunch', '/pages/passenger/index'],
  ])
})
