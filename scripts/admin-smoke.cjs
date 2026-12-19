// Optional browser check. Use a Playwright installation available to Node and a separate test build.
const { chromium } = require('playwright')
const path = require('node:path')
const assert = require('node:assert/strict')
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
    await page.route('**/*', (route) => {
      const req = route.request(),
        url = new URL(req.url())
      if (url.origin !== 'https://fixture.test') return route.abort()
      if (url.pathname === '/api') {
        const input = req.postDataJSON()
        actions.push(input.action)
        if (input.action !== 'login') assert.equal(req.headers().authorization, 'Bearer fixture')
        const data = {
          login: { token: 'fixture' },
          dashboard: { online: 13, calls: 44, completed: 39, expired: 2 },
          settings: {
            radiusMeters: 2500,
            orderTimeoutSeconds: 300,
            serviceCity: '测试市',
            announcement: '',
          },
          orderDetail: { ...row, passengerPhone: '13800000000' },
        }[input.action] || {
          items: ['orders', 'exportOrders'].includes(input.action) ? [row] : [],
          more: false,
        }
        return route.fulfill({ json: { data } })
      }
      return route.fulfill({
        path: path.join('.test-build/admin', url.pathname === '/' ? 'index.html' : url.pathname),
      })
    })
    await page.goto('https://fixture.test/')
    await page.getByPlaceholder('请输入账号').fill('staff')
    await page.getByPlaceholder('请输入密码').fill('local-only')
    const click = (label) => page.getByRole('button', { name: label, exact: true }).click()
    await page.locator('button[type=submit]').click()
    await page.getByText('在线司机').waitFor()
    await page.screenshot({ path: '.test-build/dashboard.png' })
    await click('司机管理')
    await click('添加司机')
    await page.locator('dialog input').first().fill('测试司机')
    await page.locator('dialog input').nth(1).fill('13800000000')
    await page.locator('dialog input').nth(2).fill('测试车牌')
    await page.locator('dialog input').nth(3).fill('捷达')
    await page.locator('dialog button[type=submit]').click()
    await click('乘客管理')
    await click('叫车订单')
    await page.getByText('138****0000', { exact: true }).waitFor()
    await click('详情')
    await page.getByText('13800000000', { exact: true }).waitFor()
    await click('关闭')
    const download = page.waitForEvent('download')
    await click('导出筛选结果')
    const file = await download
    assert.ok(file.suggestedFilename().endsWith('.xlsx'))
    await file.saveAs('.test-build/export.xlsx')
    await click('意见反馈')
    await click('平台设置')
    await page.locator('form.settings button[type=submit]').waitFor()
    await page.locator('input[type=number]').first().fill('2400')
    await page.locator('form.settings button[type=submit]').click()
    await click('操作日志')
    await click('退出登录')
    await page.getByPlaceholder('请输入账号').waitFor()
    assert.ok(actions.includes('saveDriver') && actions.includes('saveSettings'))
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
