// Optional browser check. Use a Playwright installation available to Node and a separate test build.
const { chromium } = require('playwright')
const path = require('node:path')
const assert = require('node:assert/strict')
const { actionsFor, builtin, sections } = require('../backend/cloudfunctions/admin/core/operations')
async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH || undefined,
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const row = {
      _id: 'test-order',
      passengerPhone: '138****0000',
      status: 'accepted',
      pickupAddress: '人民广场',
      createdAt: Date.now(),
    }
    const actions = []
    let releasePassengers
    const passengers = new Promise((resolve) => {
      releasePassengers = resolve
    })
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      if (url.origin !== 'https://fixture.test') return route.abort()
      if (url.pathname === '/api') {
        const input = req.postDataJSON()
        actions.push(input.action)
        if (input.action === 'passengers') await passengers
        if (input.action !== 'login') assert.equal(req.headers().authorization, 'Bearer fixture')
        const role = input.username === 'viewer' ? builtin.viewer : sections
        const data = {
          login: {
            token: 'fixture',
            permissions: [...role, ...actionsFor(role)],
          },
          dashboard: {
            pending: 1,
            online: 13,
            available: 9,
            acceptanceRate: 92.5,
            waiting: 3,
            overdue: 0,
            delayed: 0,
            expiryBacklog: 0,
            longestWaitSeconds: 42,
            calls: 44,
            completed: 39,
            expired: 2,
            cancelled: 2,
            cancellationRate: 4.5,
            acceptanceSeconds: 18,
          },
          pendingCount: { pending: 1, alerts: 1, sos: 1 },
          alerts: { items: [{ _id: 'signal', kind: 'sos', handled: false }], more: false },
          driverDetail: {
            _id: 'taxi-1',
            revision: 'r1',
            name: '测试司机',
            plate: '吉H12345',
            vehicleModel: '捷达',
            expiry: {},
          },
          drivers: {
            items: [
              {
                _id: 'taxi-1',
                name: '测试司机',
                phone: '138****0000',
                plate: '吉H12345',
                vehicleModel: '捷达',
                status: 'active',
              },
            ],
            more: false,
          },
          dispatch: {
            now: Date.now(),
            truncated: false,
            missing: 0,
            disconnected: [{ plate: '吉H56789', lastSeenAt: Date.now() - 75000 }],
            points: ['free', 'pending', 'accepted', 'arrived', 'busy'].map((kind, i) => ({
              label: ['吉H12345', '人民广场南门', '火车站', '市医院', '吉H12346'][i],
              kind,
              latitude: 42.9 + [0, 0.001, -0.002, 0.003, -0.001][i],
              longitude: 129.5 + i * 0.002,
              time: Date.now(),
            })),
          },
          settings: {
            radiusMeters: 2500,
            orderTimeoutSeconds: 300,
            serviceCity: '测试市',
            announcement: '',
          },
          orderDetail: { ...row, canResolve: true, fareLines: [], adjustments: [], sensitive: null },
        }[input.action] || {
          items: ['orders', 'exportOrders'].includes(input.action) ? [row] : [],
          more: false,
        }
        return route.fulfill({ json: { data } })
      }
      return route.fulfill({
        path: path.join(
          process.env.ADMIN_SMOKE_DIR || '.test-build/admin',
          url.pathname === '/' ? 'index.html' : url.pathname,
        ),
      })
    })
    await page.clock.setFixedTime(new Date('2027-02-04T10:00:00+08:00'))
    await page.goto('https://fixture.test/')
    await page.getByPlaceholder('请输入账号').waitFor()
    const images = page.locator('img')
    assert.ok((await images.count()) >= 3)
    await images.evaluateAll((items) => Promise.all(items.map((image) => image.decode())))
    const button = await page.locator('button[type=submit]').boundingBox()
    const arrow = await page.locator('button[type=submit] .t-icon-arrow-right').boundingBox()
    assert.ok(arrow && button && arrow.x > button.x + button.width * 0.7, 'login arrow clears the label')
    await page.screenshot({ path: '.test-build/login.png' })
    // A missing illustration must restore the ordinary login screen.
    await page.route('**/holidays/eve.jpg', (route) => route.abort())
    await page.clock.setFixedTime(new Date('2027-02-05T10:00:00+08:00'))
    const failed = page.waitForEvent('requestfailed', (req) => req.url().endsWith('/holidays/eve.jpg'))
    await page.evaluate(() => document.dispatchEvent(new globalThis.Event('visibilitychange')))
    await failed
    await page.locator('.login-brand .cab').waitFor()
    await page.clock.setFixedTime(new Date('2027-02-06T10:00:00+08:00'))
    await page.evaluate(() => document.dispatchEvent(new globalThis.Event('visibilitychange')))
    async function checkScene(view) {
      const art = page.locator('.festival-' + view + ' img[src$="/spring.jpg"]')
      await art.waitFor()
      await art.evaluate((image) => image.decode())
      await page.screenshot({ path: '.test-build/holiday-' + view + '.png' })
      await page.setViewportSize({ width: 390, height: 844 })
      await art.waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
      await page.screenshot({ path: '.test-build/holiday-' + view + '-mobile.png' })
      await page.setViewportSize({ width: 1280, height: 800 })
    }
    await checkScene('login')
    await page.getByPlaceholder('请输入账号').fill('staff')
    await page.getByPlaceholder('请输入密码').fill('local-only')
    const click = (label) => page.getByRole('button', { name: label, exact: true }).click()
    const go = (label) => page.getByRole('navigation').getByRole('link', { name: label, exact: true }).click()
    await page.locator('button[type=submit]').click()
    await page.getByText('在线司机').waitFor()
    await page.getByText('4.5%', { exact: true }).waitFor()
    await page.getByText('18 秒', { exact: true }).waitFor()
    await page.getByText('92.5%', { exact: true }).waitFor()
    await page.getByText('42 秒', { exact: true }).waitFor()
    assert.ok(actions.includes('dashboard'))
    await page.locator('.sos-banner').waitFor()
    assert.ok(actions.includes('pendingCount'))
    await page.locator('.fleet-counts').waitFor()
    assert.ok(actions.includes('dispatch'))
    await checkScene('dashboard')
    await page.screenshot({ path: '.test-build/dashboard.png' })
    await page.getByRole('link', { name: /接驾超时待核实/ }).click()
    const status = page.getByRole('group', { name: '订单状态' }).getByRole('button', { pressed: true })
    await status.waitFor()
    assert.equal(await status.innerText(), '接驾超时')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('link', { name: '叫车订单', exact: true }).click()
    await page.waitForURL('**/#/orders')
    await page.locator('td[data-label="上车点"]').waitFor()
    assert.equal(await status.innerText(), '全部')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.setViewportSize({ width: 1280, height: 800 })
    await go('实时调度')
    await page.getByText('人民广场南门').waitFor()
    await page.screenshot({ path: '.test-build/dispatch.png' })
    await click('筛选')
    await page.getByRole('button', { name: /^待接单/ }).click()
    assert.equal(await page.locator('.rows button').count(), 1)
    await page.locator('.rows button').first().click()
    await go('司机管理')
    await page.locator('td.actions summary').first().click()
    await click('编辑车辆')
    await page.locator('dialog[open] input').first().fill('王师傅')
    const reloaded = page.waitForRequest(
      (req) => req.method() === 'POST' && req.postDataJSON().action === 'drivers',
    )
    await page.locator('dialog[open] button[type=submit]').click()
    await reloaded
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    const pendingRequest = page.waitForRequest(
      (req) => req.method() === 'POST' && req.postDataJSON().action === 'passengers',
    )
    await go('乘客管理')
    await pendingRequest
    await go('叫车订单')
    await page.getByText('138****0000', { exact: true }).waitFor()
    releasePassengers()
    await click('详情')
    await page.locator('dialog[open]').getByText('138****0000', { exact: true }).waitFor()
    await page.getByPlaceholder('填写处理原因').fill('双方确认已结束')
    await click('结束超时订单')
    await click('结束订单')
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    assert.ok(actions.includes('resolvePickup'))
    const download = page.waitForEvent('download')
    await click('导出筛选结果')
    await click('导出 Excel')
    const file = await download
    assert.ok(file.suggestedFilename().endsWith('.xlsx'))
    await file.saveAs('.test-build/export.xlsx')
    // Feedback stays reachable by address but is left out of the menu.
    await page.goto('https://fixture.test/#/feedback')
    await page.getByRole('heading', { name: '意见反馈' }).waitFor()
    await go('平台设置')
    await page.locator('form.settings button[type=submit]').waitFor()
    await page.locator('input[type=number]').first().fill('2400')
    await page.locator('form.settings button[type=submit]').click()
    await go('操作日志')
    await page.waitForURL('**/#/logs')
    await page.getByRole('heading', { name: '操作日志' }).waitFor()
    await click('退出登录')
    await page.getByPlaceholder('请输入账号').waitFor()
    assert.ok(actions.includes('saveDriver') && actions.includes('saveSettings'))
    const beforeViewer = actions.length
    await page.getByPlaceholder('请输入账号').fill('viewer')
    await page.getByPlaceholder('请输入密码').fill('local-only')
    await page.locator('button[type=submit]').click()
    await page.getByText('在线司机').waitFor()
    assert.equal(await page.locator('nav a').count(), 1)
    await page.goto('https://fixture.test/#/drivers')
    await page.waitForURL('**/#/dashboard')
    assert.deepEqual(actions.slice(beforeViewer), ['login', 'dashboard'])
    assert.deepEqual(errors, [])
    console.log('Passed:', actions.join(', '))
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
