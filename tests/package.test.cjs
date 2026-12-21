const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const { stage, publicConfig } = require('../scripts/release.cjs')
const example = require('../deployment.example.json')
test('WeChat development roots point to the mobile client and both cloud functions', () => {
  const config = require('../project.config.json')
  assert.equal(config.miniprogramRoot, 'frontend/miniprogram/')
  assert.equal(config.srcMiniprogramRoot, config.miniprogramRoot)
  assert.equal(config.cloudfunctionRoot, 'backend/cloudfunctions/')
  for (const name of ['orders', 'admin'])
    assert.ok(fs.existsSync(path.join(config.cloudfunctionRoot, name, 'index.js')))
})

test('standalone services and Mini Program use the current shared sources', () => {
  function same(source, target) {
    assert.ok(fs.readFileSync(source).equals(fs.readFileSync(target)), target + ' differs from ' + source)
  }
  for (const source of [
    'contracts/orders.ts',
    'domain/dispatch.ts',
    'domain/vehicle.ts',
    'domain/documents.ts',
    'domain/holidays.ts',
  ])
    same('shared/' + source, 'frontend/miniprogram/shared/' + source)
  for (const name of ['orders', 'admin']) {
    const root = 'backend/cloudfunctions/' + name + '/'
    same('.test-build/strict/backend/common/contracts.js', root + 'contracts.js')
    same('.test-build/strict/shared/domain/vehicle.js', root + 'vehicle.js')
    same('.test-build/strict/shared/domain/documents.js', root + 'documents.js')
    same('backend/common/postgres.cjs', root + 'postgres.cjs')
  }
  same('backend/common/postgres.cjs', 'backend/realtime/postgres.cjs')
  same('.test-build/strict/shared/domain/dispatch.js', 'backend/cloudfunctions/orders/dispatch.js')
})

test('production checks reject a mismatched policy, dev SMS and an invalid provider URL', () => {
  const { preflight } = require('../scripts/preflight.cjs')
  const client = {
    ...example,
    realtimeUrl: 'wss://taxi.example.invalid/live',
    templateId: 'booking',
    environment: 'test',
    termsVersion: 'v1',
    agreement: 'a',
    privacyPolicy: 'b',
  }
  const env = {
    APP_ENV: 'prod',
    REALTIME_SECRET: 'z'.repeat(32),
    REDIS_URL: 'rediss://:pass@redis.invalid',
    DATABASE_URL: 'postgresql://ops:pass@db.invalid/jdl',
    SMS_PROVIDER: 'gateway',
    SMS_GATEWAY_URL: 'https://example.invalid/send',
    SMS_GATEWAY_TOKEN: 'fixture',
    SMS_CODE_SECRET: 'x'.repeat(20),
    ADMIN_TOKEN_SECRET: 'y'.repeat(32),
    ADMIN_ORIGIN: 'https://admin.example.invalid',
    TERMS_VERSION: 'v1',
    ACCEPT_TEMPLATE_ID: 'booking',
    ACCEPT_TEMPLATE_FIELDS: '{"thing1":"plate"}',
  }
  assert.deepEqual(preflight(client, env), [])
  assert.ok(preflight(null, env).includes('TERMS_VERSION'))
  assert.ok(preflight({ ...client, termsVersion: 42 }, env).includes('TERMS_VERSION'))
  assert.deepEqual(preflight(client, { ...env, TEST_CODE: 'fixture' }), ['TEST_PHONE/TEST_CODE'])
  const driver = { ...client, driverTemplateId: 'driver-call' }
  assert.deepEqual(preflight(driver, env), ['DRIVER_TEMPLATE_ID', 'DRIVER_TEMPLATE_FIELD'])
  assert.deepEqual(
    preflight(driver, { ...env, DRIVER_TEMPLATE_ID: 'driver-call', DRIVER_TEMPLATE_FIELD: 'thing1' }),
    [],
  )
  assert.deepEqual(preflight(client, { ...env, PG_POOL_MAX: '0' }), ['PG_POOL_MAX'])
  assert.deepEqual(preflight(client, { ...env, PG_POOL_MAX: '2' }), [])
  assert.throws(() => publicConfig({ ...client, realtimeUrl: 'ws://invalid/live' }))
  assert.deepEqual(
    preflight(client, { ...env, REALTIME_SECRET: env.ADMIN_TOKEN_SECRET, REDIS_URL: '', DATABASE_URL: '' }),
    ['DATABASE_URL', 'REDIS_URL', 'REALTIME_SECRET'],
  )
  assert.throws(() => publicConfig({ ...client, privacyPolicy: ' ' }))
  assert.deepEqual(
    preflight(client, {
      ...env,
      TERMS_VERSION: 'v2',
      SMS_PROVIDER: 'dev',
      SMS_GATEWAY_URL: 'http://example.invalid',
    }),
    ['SMS_PROVIDER', 'SMS_GATEWAY_URL', 'TERMS_VERSION'],
  )
})
test('release refuses empty client configuration', () => assert.throws(() => publicConfig(example)))
test('isolated production package has no simulator, credentials or sample map', (t) => {
  const dir = fs.mkdtempSync(path.resolve('.test-build', 'check-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const out = path.join(dir, 'app')
  const bytes = stage(
    {
      ...example,
      realtimeUrl: 'wss://taxi.example.invalid/live',
      templateId: 'test-template',
      environment: 'test-env',
      agreement: '测试协议',
      privacyPolicy: '测试隐私政策',
      termsVersion: 'v1',
      background: true,
      voice: true,
      secret: 'never-copy',
    },
    out,
  )
  const root = path.join(out, 'miniprogram')
  const project = JSON.parse(fs.readFileSync(path.join(out, 'project.config.json'), 'utf8'))
  assert.equal(project.miniprogramRoot, 'miniprogram/')
  assert.equal(project.srcMiniprogramRoot, project.miniprogramRoot)
  assert.ok(!('cloudfunctionRoot' in project))
  assert.deepEqual(fs.readdirSync(out).sort(), ['miniprogram', 'project.config.json'])
  assert.ok(bytes < 2000000)
  for (const p of ['services/local.ts', 'services/demo.ts', 'node_modules'])
    assert.ok(!fs.existsSync(path.join(root, p)))
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  assert.ok(!read('config.ts').includes('never-copy'))
  assert.match(read('config.ts'), /"privacyPolicy":"测试隐私政策"/)
  assert.match(read('config.ts'), /"termsVersion":"v1"/)
  assert.doesNotMatch(read('pages/entry/index.wxml'), /getPhoneNumber/)
  // Pages never branch on demo mode: only the data and device adapters know about it.
  for (const page of ['entry', 'passenger', 'driver', 'apply', 'account'])
    assert.ok(!/demo|simulator/.test(read('pages/' + page + '/index.wxml')), page)
  assert.ok(read('services/runtime.ts').includes('simulator:Simulator|null=null'))
  const manifest = JSON.parse(read('app.json'))
  assert.ok(manifest.requiredPrivateInfos.includes('startLocationUpdateBackground'))
  assert.equal(manifest.plugins.WechatSI.provider, 'wx069ba97219f66d99')
  assert.ok(read('config.ts').includes('"voice":true'))
  const holidays = fs.readdirSync('shared/assets/holidays').map((name) => 'holidays/' + name)
  for (const file of ['logo.png', 'flower.png', 'taxi.svg', 'skyline.svg', ...holidays])
    assert.deepEqual(
      fs.readFileSync(path.join(root, 'assets', file)),
      fs.readFileSync('shared/assets/' + file),
    )
  assert.deepEqual(fs.readdirSync(path.join(root, 'shared')).sort(), ['contracts', 'domain'])
})
