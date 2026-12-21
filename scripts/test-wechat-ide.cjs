// Optional WeChat DevTools test. See docs/mini-program-ux.md for the two launch steps.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const booking = require('./booking-journey.cjs')
const { clientRoot, standaloneProject } = require('./wechat-project.cjs')
const root = path.resolve(__dirname, '..')
const runs = path.join(root, '.test-build', 'ide-tests')

function prepare() {
  const config = fs.readFileSync(path.join(root, clientRoot, 'config.ts'), 'utf8')
  assert.match(config, /^\s*environment:\s*'',\s*$/m, 'Requires the local demo configuration')
  const project = fs.mkdtempSync(path.join(runs, 'project-'))
  const tag = path.basename(project)
  const settings = { ...standaloneProject(), projectname: 'JinDalLai-' + tag }
  const app = path.join(project, settings.miniprogramRoot)
  fs.writeFileSync(path.join(project, 'project.config.json'), JSON.stringify(settings, null, 2))
  fs.cpSync(path.join(root, clientRoot), app, {
    recursive: true,
    filter: (file) => !['node_modules', 'package-lock.json', 'package.json'].includes(path.basename(file)),
  })
  assert.ok(
    fs.existsSync(path.join(app, 'miniprogram_npm/tdesign-miniprogram/button')),
    'Run npm run components first',
  )
  // DevTools can share storage between projects with the same AppID. Namespace only the
  // disposable copy and disable wholesale clearing. Never reset existing developer data.
  for (const dir of ['services', 'pages', 'components']) {
    for (const file of fs.readdirSync(path.join(app, dir), { recursive: true })) {
      if (!file.endsWith('.ts')) continue
      const target = path.join(app, dir, file)
      const source = fs.readFileSync(target, 'utf8')
      let copy = source
        .replace(/wx\.(?:get|set|remove)StorageSync(?:\?\.)?\(/g, "$&'" + tag + "/' + ")
        .replaceAll('wx.clearStorageSync()', 'throw Error("Test storage reset disabled")')
      if (target === path.join(app, 'pages/entry/index.ts')) {
        copy = copy.replace('data: {', "data: { testRun: '" + tag + "',")
        assert.ok(copy.includes(tag + "',"))
      }
      if (source !== copy) fs.writeFileSync(target, copy)
    }
  }
  console.log(project)
}

async function run(project, port) {
  assert.equal(path.dirname(path.resolve(project)), runs)
  const tag = path.basename(project)
  assert.match(tag, /^project-[\w-]+$/)
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
  const automator = require(path.join(runs, 'node_modules/miniprogram-automator'))
  const endpoint = 'ws://127.0.0.1:' + port
  const program = await automator.connect({ wsEndpoint: endpoint })
  const out = path.join(runs, 'screens-' + tag)
  const failures = []
  program.on('exception', (e) => failures.push(e))
  let page,
    count = 0,
    identified = false
  async function wait(read, label) {
    const until = Date.now() + 15000
    do {
      if (failures.length) throw new Error(JSON.stringify(failures[0]))
      const value = await read()
      if (value) return value
      await sleep(150)
    } while (Date.now() < until)
    throw Error('Timed out waiting for ' + label + ' on ' + page?.path)
  }
  const check = (predicate, label) =>
    wait(async () => {
      const data = await page.data()
      return predicate(data) && data
    }, label)
  async function capture(label) {
    await sleep(label.startsWith('passenger-') ? 2450 : 550)
    const file = String(++count).padStart(2, '0') + '-' + label + '.png'
    await program.screenshot({ path: path.join(out, file) })
    console.log(file)
  }
  try {
    fs.mkdirSync(out)
    const ui = {
      async screen(name, predicate, state = 'login') {
        const label = name + '-' + state
        const data = await wait(async () => {
          page = await program.currentPage()
          if (page?.path !== 'pages/' + name + '/index') return
          const data = await page.data()
          if (!identified) {
            assert.equal(data.testRun, tag, 'Refusing to interact with a different project')
            identified = true
          }
          return predicate(data) && data
        }, label)
        await capture(label)
        return data
      },
      async check(predicate, label) {
        const data = await check(predicate, label)
        if (label === 'incoming request') await capture('driver-incoming')
        if (label === 'offer retained after dismiss') await capture('driver-offer-list')
        return data
      },
      async input(index, value) {
        const field = await wait(async () => (await page.$$('input'))[index], 'input ' + index)
        await field.input(value)
        await check((s) => (index ? s.code : s.phone) === value, 'input event')
      },
      async tap(selector, index = 0, child) {
        const el = await wait(async () => (await page.$$(selector))[index], selector)
        const button = child ? await wait(() => el.$(child), child) : el
        await button.tap()
      },
    }
    await booking(ui)
    const { screen, tap } = ui
    for (const section of ['history', '']) {
      await program.navigateBack()
      await screen('account', (s) => s.ready && s.page === section, section || 'profile')
    }
    for (const [index, section] of [
      [1, 'help'],
      [3, 'feedback'],
      [4, 'settings'],
    ]) {
      await tap('.menu', index)
      await screen('account', (s) => s.ready && s.page === section, section)
      await program.navigateBack()
      await screen('account', (s) => s.ready && !s.page, 'profile')
    }
    await program.navigateBack()
    const rider = (phase) =>
      screen('passenger', (s) => s.localPreview && s.ready && s.phase === phase && !s.busy, phase)
    const driver = (phase) =>
      screen('driver', (s) => s.localPreview && s.ready && s.phase === phase && !s.busy, phase)
    await rider('idle')
    const profile = () => screen('account', (s) => s.ready && !s.page, 'profile')
    const swap = async () => {
      await tap('.nav-icon')
      await profile()
      await tap('.nav-action')
    }
    await tap('.book', 0, '.t-button')
    await rider('calling')
    await swap()
    await driver('offline')
    // The night switch lives in settings.
    await tap('.nav-icon')
    await profile()
    await tap('.menu', 6)
    await screen('account', (s) => s.ready && s.page === 'settings', 'settings')
    await tap('.night-mode')
    await program.navigateBack()
    await profile()
    await program.navigateBack()
    await driver('offline')
    await check((s) => s.theme === 'dark', 'night mode')
    await capture('driver-night')
    await tap('.btn-primary')
    await check((s) => s.phase === 'listening' && s.focus, 'second request')
    await capture('driver-night-incoming')
    await tap('.incoming', 0, '.ct-grab')
    await driver('enRoute')
    await tap('.cancel-request')
    await tap('.reason-sheet', 0, '.as-option')
    await capture('driver-reason')
    await check((s) => s.sheet && s.phase === 'enRoute', 'confirmation required')
    await tap('.reason-sheet', 0, '.as-confirm')
    await driver('listening')
    await tap('.pickup-actions .btn-outline', 1)
    await driver('offline')
    await swap()
    assert.ok((await rider('closed')).reason)
    await tap('.pair .btn-primary')
    await rider('calling')
    console.log('PASS: account pages, night mode, driver cancellation reason and rider retry')
    assert.deepEqual(failures, [])
    console.log(out)
  } catch (error) {
    if (identified) await capture('failure').catch(() => {})
    throw error
  } finally {
    await program.disconnect()
  }
}
if (process.argv[2] === '--prepare') prepare()
else
  run(process.argv[2], Number(process.argv[3])).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
