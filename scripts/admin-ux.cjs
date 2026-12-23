// Run against the same isolated fixture build as admin-smoke.cjs. No live requests.
const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('playwright')
const { actionsFor, sections, builtin } = require('../backend/cloudfunctions/admin/core/operations')

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })
    page.setDefaultTimeout(4500)
    let locationVersion = 0
    let hold
    const errors = [],
      calls = [],
      fail = new Set(['pendingCount']),
      expired = new Set()
    const data = {
      drivers: {
        items: [{ _id: 'd1', name: '测试司机', plate: '测试001', phone: '138****0000', status: 'active' }],
        more: false,
      },
      dashboard: {},
      dispatch: {
        points: [
          { kind: 'free', latitude: 42.9, longitude: 129.5, paused: true, label: '测试车', time: Date.now() },
        ],
        disconnected: [],
        missing: 0,
        truncated: false,
        now: Date.now(),
      },
      orderDetail: {
        _id: 'order-test',
        status: 'completed',
        fareLines: [],
        adjustments: [],
        sensitive: null,
      },
      pendingCount: { pending: 2, alerts: 1, sos: 1, unacknowledged: ['urgent0:0'] },
      sosContact: { phone: '13800000000', point: '42.12345,129.12345' },
    }
    page.on('pageerror', (e) => errors.push(e.message))
    const count = (action) => calls.filter((c) => c.action === action).length
    const last = (action) => calls.findLast((c) => c.action === action)
    const loc = (s) => page.locator(s)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const go = async (key) => {
      await loc('nav a[href="#/' + key + '"]').click()
      await page.waitForURL('**/#/' + key)
    }
    const login = async (name) => {
      await page.getByPlaceholder('请输入账号').fill(name)
      await page.getByPlaceholder('请输入密码').fill('synthetic')
      await loc('form button[type=submit]').click()
      await loc('.metrics.live').waitFor()
    }
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      if (url.origin !== 'https://fixture.test') return route.abort()
      if (url.pathname !== '/api')
        return route.fulfill({
          path: path.join(
            process.env.ADMIN_SMOKE_DIR || '.test-build/admin',
            url.pathname === '/' ? 'index.html' : url.pathname,
          ),
        })
      const input = req.postDataJSON()
      calls.push(input)
      const { action } = input
      const first =
        action === 'alerts' && input.before
          ? Number(input.before.id.slice('urgent'.length)) + 1
          : input.offset
      if (hold?.action === action) await hold.promise
      if (expired.has(action)) return route.fulfill({ status: 401, json: { message: '请重新登录' } })
      if (fail.has(action)) return route.fulfill({ status: 503, json: { message: '模拟加载失败' } })
      const role = builtin[input.username] || sections
      const result =
        action === 'login'
          ? { token: 'fixture', permissions: [...role, ...actionsFor(role)] }
          : action === 'alerts'
            ? {
                items:
                  input.filter.handled === 'done'
                    ? []
                    : Array.from({ length: data.pendingCount.sos }, (_, i) => ({
                        _id: 'urgent' + i,
                        createdAt: Date.now() - i,
                        kind: 'sos',
                        locationVersion,
                        handled: false,
                        responder: data.responder,
                      })).slice(first, first + 20),
                more: data.pendingCount.sos > first + 20,
              }
            : action === 'orders'
              ? {
                  items: [
                    {
                      _id: 'order-' + count('orders'),
                      status: input.filter.status || 'accepted',
                      createdAt: Date.now(),
                    },
                  ],
                  more: true,
                }
              : data[action] || { items: [], more: false }
      return route.fulfill({ json: { data: result } })
    })
    await page.clock.install()
    await page.goto('https://fixture.test/')
    await login('owner')
    await loc('.fleet-counts .paused').waitFor()
    assert.match(await loc('.fleet-counts .paused').innerText(), /暂停接单\s+1/)
    fail.add('dispatch')
    await button('刷新').click()
    await page.getByText('位置暂时不可用').waitFor()
    assert.equal(await loc('.fleet-counts').count(), 0)
    fail.delete('dispatch')
    await loc('.latest tbody a').first().waitFor()
    await button('管理员资料').click()
    assert.match(await loc('.operator-profile').innerText(), /owner/)
    await loc('.operator-profile header button').click()
    await page.getByText('暂时无法获取待处理数量', { exact: false }).first().waitFor()
    const urgent = loc('.queue a[href*="kind=sos"] b')
    assert.equal(await urgent.innerText(), '—')
    fail.clear()
    await button('重试').click()
    const banner = loc('a.sos-banner')
    await banner.waitFor()
    assert.equal(await urgent.innerText(), '1')
    assert.match(await loc('nav a[href="#/alerts"]').getAttribute('aria-label'), /1 条紧急求助/)
    const advance = async (ms) => {
      const next = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.request().postDataJSON().action === 'pendingCount',
      )
      await page.clock.fastForward(ms)
      await next
    }
    fail.add('pendingCount')
    await advance(15000)
    await page.getByText(/待处理数量更新失败/).waitFor()
    assert.match(await urgent.innerText(), /上次/)
    fail.clear()
    await page.evaluate(() => globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange')))
    await page.getByText(/待处理数量更新失败/).waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 390, height: 844 })
    await banner.click()
    await loc('tbody .flag').waitFor()
    await loc('select[aria-label="处理状态"]').selectOption('done')
    await button('查询').click()
    await page.getByText('暂无记录').waitFor()
    // The filtered view may already be at the banner URL. A new call must still alert.
    Object.assign(data.pendingCount, { sos: 2, alerts: 2, unacknowledged: ['urgent0:0', 'urgent1:0'] })
    await advance(15000)
    await banner.filter({ hasText: '2 条紧急求助' }).waitFor()
    await page.clock.fastForward(1100)
    assert.match(await page.title(), /紧急求助/)
    await banner.click()
    await loc('tbody .flag').nth(1).waitFor()
    await page.clock.fastForward(1100)
    await loc('td.actions button').first().click()
    await button('查看求助电话和定位（留痕）').click()
    await loc('dialog[open] a[href^="tel:"]').waitFor()
    assert.equal(last('sosContact').id, 'urgent0')
    locationVersion = 2
    data.sosContact.point = '42.90000,129.50000'
    await advance(16000)
    await page.getByText('已收到最新定位').waitFor()
    assert.equal(await loc('dialog[open] a[href^="tel:"]').count(), 0)
    await button('查看求助电话和定位（留痕）').click()
    await page.getByText(/在腾讯地图查看 42.90000/).waitFor()
    assert.equal(count('sosContact'), 2)
    await button('确认接手').click()
    await loc('dialog[open]').waitFor()
    assert.equal(last('handleAlert').stage, 'claimed')
    await button('关闭').click()
    data.pendingCount.unacknowledged = []
    await advance(5500)
    await page.clock.fastForward(1100)
    assert.doesNotMatch(await page.title(), /紧急求助/)
    data.pendingCount.unacknowledged = ['urgent2:0']
    await advance(5500)
    await page.clock.fastForward(1100)
    assert.match(await page.title(), /紧急求助/)
    assert.equal(await loc('tbody .flag').count(), 2)
    assert.equal(last('alerts').filter.kind, 'sos')
    assert.equal(last('alerts').filter.handled, 'open')
    data.pendingCount.sos = 21
    await button('刷新').first().click()
    await button('下一页').click()
    await page.getByText(/第 2 页/).waitFor()
    assert.equal(last('alerts').before.id, 'urgent19')
    assert.equal(await loc('tbody .flag').count(), 1)
    data.pendingCount.unacknowledged = []
    data.pendingCount.sos = 0
    await go('dashboard')
    await banner.waitFor({ state: 'hidden' })
    const n = count('pendingCount')
    await advance(5500)
    assert.ok(count('pendingCount') > n)
    fail.add('driverAreas')
    await go('drivers')
    await loc('td.actions summary').click()
    await button('派单设置').click()
    await page.getByText(/区域加载失败/).waitFor()
    assert.ok(await button('保存').isDisabled())
    fail.clear()
    data.driverAreas = { global: true, items: [] }
    await button('重试').click()
    await page.getByText(/区域加载失败/).waitFor({ state: 'hidden' })
    await page.getByText(/正在加载区域/).waitFor({ state: 'hidden' })
    assert.ok(await button('保存').isEnabled())
    await button('关闭').click()
    // The first action is in the row; the rest open from 更多.
    const actions = loc('td.actions button')
    const menu = loc('td.actions details')
    await actions.first().waitFor()
    assert.equal(await actions.count(), 5)
    for (const width of [320, 360, 375, 390, 414, 768, 860, 861, 1024, 1031, 1280, 1366]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(
        await loc('.driver-records').evaluate((el) => el.scrollWidth <= el.clientWidth),
        'Driver table overflow at ' + width,
      )
      if (!(await menu.evaluate((el) => el.open))) await loc('td.actions summary').click()
      for (const action of await actions.all()) {
        await action.focus()
        assert.ok(
          await action.evaluate((el) => {
            const a = el.getBoundingClientRect(),
              card = el.closest('.records').getBoundingClientRect()
            return a.left >= card.left && a.right <= card.right && a.width > 0 && el.matches(':focus')
          }),
          'Driver action clipped at ' + width,
        )
      }
    }
    assert.equal(await loc('table').evaluate((el) => globalThis.getComputedStyle(el).display), 'table')
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      await button('菜单与搜索').click()
      await loc('[aria-label="搜索内容"]').fill('叫车')
      await loc('.directory a[href="#/orders"]').click()
      await page.waitForURL('**/#/orders')
      const status = page.getByRole('group', { name: '订单状态' })
      const download = button('导出筛选结果')
      await loc('td.actions button').first().waitFor()
      if (width === 390) {
        assert.ok((await loc('td.actions button').first().boundingBox()).y < 844)
      }
      await button('更多筛选').click()
      await loc('input[aria-label="订单编号"]').fill('order-test')
      await button('查订单').click()
      await page.getByRole('heading', { name: '订单详情' }).waitFor()
      assert.equal(last('orderDetail').id, 'order-test')
      await button('关闭').click()
      await status.getByRole('button', { name: '已完成', exact: true }).click()
      await loc('.chips button[aria-pressed=true]').filter({ hasText: '已完成' }).waitFor()
      assert.equal(last('orders').filter.status, 'completed')
      await button('下一页').click()
      await page.getByText(/第 2 页/).waitFor()
      await button('下一页').click()
      await page.getByText(/第 3 页/).waitFor()
      const phone = loc('input[aria-label="乘客手机号"]')
      await phone.fill('123')
      assert.ok(await download.isDisabled())
      await phone.fill('')
      fail.add('orders')
      await loc('.chips button').filter({ hasText: '已接单' }).click()
      await loc('.order-results [role=alert]').waitFor()
      assert.equal(await loc('.chips [aria-pressed=true]').innerText(), '已完成')
      assert.ok(await download.isDisabled())
      fail.clear()
      await button('重试').click()
      await loc('.chips button[aria-pressed=true]').filter({ hasText: '已接单' }).waitFor()
      assert.equal(last('orders').offset, 0)
      assert.equal(last('orders').before, undefined)
      await download.click()
      assert.match(await loc('dialog[open]').innerText(), /状态：已接单/)
      const file = page.waitForEvent('download')
      await button('导出 Excel').click()
      await file
      assert.deepEqual(last('exportOrders').filter, last('orders').filter)
      await button('菜单与搜索').click()
      await loc('[aria-label="搜索范围"]').selectOption('drivers')
      await loc('[aria-label="搜索内容"]').fill('测试司机')
      await button('搜索').click()
      await loc('.driver-records td.actions').waitFor()
      assert.equal(last('drivers').filter.keyword, '测试司机')
      assert.ok(!decodeURI(page.url()).includes('测试司机'))
      await page.getByText('行程记录', { exact: true }).click()
      await loc('.order-results td.actions').waitFor()
      assert.equal(last('orders').filter.driverId, 'd1')
      await go('dashboard')
    }
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      fail.add('areas')
      await go('areas')
      await page.getByText(/服务区域加载失败/).waitFor()
      assert.equal(await loc('.records .empty').count(), 0)
      fail.clear()
      await button('重试').click()
      await page.getByText('未设置服务区域').waitFor()
      await button('推荐上车点').click()
      await page.getByText('暂无地点').waitFor()
      fail.add('hotSpots')
      await button('热门上车地点').click()
      await page.getByText(/热门上车地点加载失败/).waitFor()
      fail.clear()
      await button('重试').click()
      await page.getByText('暂无数据').waitFor()
      fail.add('announcementAreas')
      await go('announcements')
      await page.getByText(/公告区域加载失败/).waitFor()
      // 动态 on the same page has a form of its own.
      const form = loc('main form').filter({ hasText: '发布新公告' })
      const publish = form.getByRole('button', { name: '发布', exact: true })
      await form.locator('input').first().fill('测试公告')
      await form.locator('textarea').fill('测试内容')
      assert.ok(await publish.isDisabled())
      data.announcementAreas = { items: [{ _id: 'n', name: '北区' }], global: width === 1280 }
      fail.clear()
      await button('重试').click()
      await loc('option[value=n]').waitFor({ state: 'attached' })
      assert.ok(await publish.isDisabled())
      assert.equal(await form.locator('option[value=""]').count(), width === 1280 ? 1 : 0)
      // Only an account for every area may post to everyone.
      assert.equal(await page.getByRole('heading', { name: '发布动态' }).count(), width === 1280 ? 1 : 0)
      await form.locator('select').last().selectOption('n')
      await publish.click()
      assert.match(await loc('dialog[open]').innerText(), /全部用户.*测试公告[\s\S]*北区[\s\S]*长期有效/)
      await button('取消').click()
      assert.equal(count('saveAnnouncement'), 0)
    }
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      data.settings = {
        serviceCity: '测试市',
        radiusMeters: 2100,
        orderTimeoutSeconds: 300,
        announcement: '',
      }
      data.rules = {
        dispatch: { mode: 'grab', assignSeconds: 20, weights: { distance: 0.6, score: 0.3, idle: 0.1 } },
        fare: {
          base: 900,
          baseMeters: 2000,
          perKm: 200,
          perMinute: 0,
          freeWaitMinutes: 1,
          waitPerMinute: 100,
          nightStartHour: 22,
          nightEndHour: 5,
          nightPercent: 20,
        },
        hotline: '',
        faq: [],
      }
      for (const action of ['settings', 'rules']) {
        hold = { action, ...Promise.withResolvers() }
        fail.add(action)
        await go(action)
        await loc('main [role=status]').waitFor()
        assert.equal(await loc('main input').count(), 0)
        hold.resolve()
        hold = undefined
        await loc('main [role=alert]').waitFor()
        assert.equal(await loc('main form').count(), 0)
        fail.clear()
        await button('重试').click()
        const field =
          action === 'settings' ? loc('main input[type=number]').first() : page.getByLabel('指派等待（秒）')
        await field.waitFor()
        const value = action === 'settings' ? '2400' : '30'
        assert.equal(Number(await field.inputValue()), action === 'settings' ? 2100 : 20)
        await field.fill(value)
        const submit = async () => {
          await loc('main form button[type=submit]').click()
          if (action === 'rules') {
            assert.match(await loc('dialog[open]').innerText(), /20 秒 → 30 秒/)
            await loc('dialog[open] button[type=submit]').click()
          }
        }
        const save = action === 'rules' ? 'saveRules' : 'saveSettings'
        fail.add(save)
        await submit()
        await loc('main form button[type=submit]:enabled').waitFor()
        assert.equal(Number(await field.inputValue()), Number(value))
        fail.clear()
        await submit()
        await page
          .getByText(action === 'rules' ? '派单规则已保存' : '平台设置已保存', { exact: true })
          .last()
          .waitFor()
        assert.equal(
          action === 'rules' ? last(save).data.dispatch.assignSeconds : last(save).data.radiusMeters,
          action === 'rules' ? 30 : 2400,
        )
      }
    }
    // Approving starts from the area the applicant asked for.
    data.applications = {
      items: [{ _id: 'a1', name: '申请人', plate: '测试002', phone: '139****0000' }],
      more: false,
    }
    data.applicantDetail = {
      _id: 'a1',
      revision: 'r1',
      name: '申请人',
      plate: '测试002',
      expiry: {},
      photos: {},
      papers: { expired: [], expiring: [] },
      areaId: 'n',
      areas: [{ _id: 'n', name: '北区' }],
      global: true,
    }
    await go('applications')
    await button('查看证件').click()
    await button('通过申请').click()
    assert.equal(await loc('dialog[open] select').inputValue(), 'n')
    await button('确认通过').click()
    await loc('dialog[open]').waitFor({ state: 'hidden' })
    assert.equal(last('reviewDriver').areaId, 'n')
    // A mistyped boundary line is named, and nothing is saved.
    data.hotSpots = {
      items: [{ count: 9, address: '很长的地址'.repeat(9), longitude: 129.51234567, latitude: 42.9 }],
    }
    await go('areas')
    await button('新增区域').click()
    await loc('dialog[open] input').first().fill('测试区域')
    await loc('dialog[open] textarea').fill('129.5,42.9\n129.55;42.9\n129.55,42.85\n129.5,42.8')
    await page.getByText('第 2 行不是有效的').waitFor()
    await button('保存区域').click()
    assert.equal(count('saveArea'), 0)
    await loc('dialog[open] textarea').fill('129.5,42.9\n129.55,42.9\n129.55,42.85')
    await button('保存区域').click()
    await loc('dialog[open]').waitFor({ state: 'hidden' })
    assert.equal(last('saveArea').polygon.length, 3)
    // A busy spot opens with values the form accepts.
    await button('热门上车地点').click()
    await loc('main td.actions button').first().click()
    await button('保存地点').click()
    await loc('dialog[open]').waitFor({ state: 'hidden' })
    assert.equal(last('saveSpot').location.longitude, 129.512346)
    // A handled alert confirmed during a background refresh is sent once that refresh ends.
    data.responder = 'other'
    data.pendingCount = { pending: 0, alerts: 1, sos: 1, unacknowledged: ['urgent0:0'] }
    await go('alerts')
    await button('处理').first().click()
    await button('接管处理').click()
    hold = { action: 'alerts', ...Promise.withResolvers() }
    const reads = count('alerts')
    const handled = count('handleAlert')
    await page.clock.fastForward(15000)
    while (count('alerts') === reads) await page.waitForTimeout(20)
    await loc('dialog[open] textarea').fill('接替值班')
    await button('确认接手').click()
    assert.equal(count('handleAlert'), handled)
    hold.resolve()
    hold = undefined
    await loc('dialog.incident[open]').waitFor()
    assert.equal(count('handleAlert'), handled + 1)
    await loc('dialog[open] header button').click()
    // The session is extended while watching for SOS calls; if it ends anyway, the page says so.
    data.renew = { token: 'fixture' }
    await page.clock.fastForward(50 * 60000)
    while (!count('renew')) await page.waitForTimeout(20)
    expired.add('pendingCount')
    await page.clock.fastForward(5000)
    await page.getByText('紧急求助提醒已停止').waitFor()
    await page.getByPlaceholder('请输入账号').waitFor()
    expired.clear()
    await login('owner')
    await page.getByText('紧急求助提醒已停止').waitFor({ state: 'hidden' })
    await button('退出登录').click()
    const orderReads = count('orders')
    const fleetReads = count('dispatch')
    await login('viewer')
    await button('管理员资料').click()
    assert.doesNotMatch(await loc('.operator-profile').innerText(), /账号与角色|叫车订单/)
    await loc('.operator-profile header button').click()
    const baseline = count('pendingCount')
    await page.clock.fastForward(61000)
    assert.equal(count('pendingCount'), baseline)
    assert.equal(count('orders'), orderReads)
    assert.equal(count('dispatch'), fleetReads)
    assert.equal(await loc('.latest').count(), 0)
    assert.equal(await banner.count(), 0)
    assert.deepEqual(errors, [])
    console.log('Passed synthetic console regressions')
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
