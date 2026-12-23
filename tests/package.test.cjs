const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const { stage, publicConfig } = require('../scripts/release.cjs')
const example = require('../deployment.example.json')

// Count the media in all components and npm bundles too. Use the stricter decimal 200 KB.
function checkMedia(root) {
  let bytes = 0
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && entry.name !== 'node_modules') visit(file)
      if (entry.isFile() && /\.(png|jpe?g|svg|gif|webp|bmp|mp3|wav|m4a|aac|ogg|flac)$/i.test(entry.name))
        bytes += fs.statSync(file).size
    }
  }
  visit(root)
  assert.ok(bytes < 200000, root + ' contains ' + bytes + ' bytes of images and audio')
  const assets = path.join(root, 'assets')
  assert.ok(fs.statSync(path.join(assets, 'call.mp3')).size > 0)
  assert.ok(!fs.existsSync(path.join(assets, 'call.wav')))
  const photos = path.join(assets, 'holidays')
  const originals = fs.readdirSync('shared/assets/holidays')
  assert.deepEqual(fs.readdirSync(photos).sort(), originals.sort())
  for (const name of originals) {
    const jpeg = fs.readFileSync(path.join(photos, name))
    assert.equal(jpeg.readUInt16BE(0), 0xffd8, name)
    assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9, name)
  }
}

test('DevTools project keeps all holiday art and the chime under the media budget', () => {
  checkMedia(require('../project.config.json').miniprogramRoot)
})

test('Mini Program pages use every registered and bundled local component', () => {
  const root = require('../project.config.json').miniprogramRoot
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  const visited = new Set()
  function visit(file) {
    if (visited.has(file)) return
    visited.add(file)
    const { usingComponents = {} } = JSON.parse(read(file + '.json'))
    const template = read(file + '.wxml').replace(/<!--[\s\S]*?-->/g, '')
    const tags = new Set(Array.from(template.matchAll(/<([\w-]+)(?=[\s/>])/g), (match) => match[1]))
    for (const [tag, target] of Object.entries(usingComponents)) {
      assert.ok(tags.has(tag), file + ' registers unused <' + tag + '>')
      const child = path.posix.resolve('/', path.posix.dirname(file), target).slice(1)
      if (child.startsWith('components/')) visit(child)
    }
  }
  for (const page of JSON.parse(read('app.json')).pages) visit(page)
  for (const file of fs.globSync('components/**/*.json', { cwd: root })) {
    const component = file.split(path.sep).join('/').slice(0, -5)
    assert.ok(visited.has(component), 'Unused component ' + component)
  }
})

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
  const postgres = fs.readdirSync('backend/common/postgres')
  const packages = ['backend/cloudfunctions/orders', 'backend/cloudfunctions/admin', 'backend/realtime']
  for (const root of packages) {
    for (const name of postgres) same('backend/common/postgres/' + name, root + '/shared/postgres/' + name)
    // Nothing stale stays behind in a generated folder.
    assert.deepEqual(fs.readdirSync(root + '/shared/postgres'), postgres)
  }
  for (const root of packages.slice(0, 2)) {
    same('.test-build/strict/backend/common/contracts.js', root + '/shared/contracts.js')
    for (const name of ['dispatch', 'vehicle', 'documents', 'fare', 'areas', 'quality'])
      same('.test-build/strict/shared/domain/' + name + '.js', root + '/shared/' + name + '.js')
    for (const name of ['counters.cjs', 'records.cjs'])
      same('backend/common/' + name, root + '/shared/' + name)
  }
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
    PAPER_STORAGE_ROOT: 'cloud://test.bucket',
    ACCEPT_TEMPLATE_ID: 'booking',
    ACCEPT_TEMPLATE_FIELDS: '{"thing1":"plate"}',
  }
  assert.deepEqual(preflight(client, env), [])
  assert.ok(preflight({ ...client, templates: { accepted: 'wrong' } }, env).includes('ACCEPT_TEMPLATE_ID'))
  assert.ok(
    preflight({ ...client, templates: { accepted: 'booking', arrived: 'booking' } }, env).includes(
      'Duplicate template IDs',
    ),
  )
  assert.ok(
    preflight(
      { ...client, templates: { accepted: 'booking', closed: 'end' } },
      { ...env, CLOSED_TEMPLATE_ID: 'end', CLOSED_TEMPLATE_FIELDS: '{"thing1":"unknown"}' },
    ).includes('CLOSED_TEMPLATE_FIELDS'),
  )
  assert.ok(preflight(null, env).includes('TERMS_VERSION'))
  assert.ok(preflight({ ...client, termsVersion: 42 }, env).includes('TERMS_VERSION'))
  assert.deepEqual(preflight(client, { ...env, TEST_CODE: 'fixture' }), ['TEST_PHONE/TEST_CODE'])
  const driver = { ...client, driverTemplateId: 'driver-call' }
  assert.deepEqual(preflight(driver, env), ['DRIVER_TEMPLATE_ID', 'DRIVER_TEMPLATE_FIELD'])
  assert.deepEqual(
    preflight(driver, { ...env, DRIVER_TEMPLATE_ID: 'driver-call', DRIVER_TEMPLATE_FIELD: 'thing1' }),
    [],
  )
  const reviewed = { ...client, reviewTemplateId: 'review' }
  assert.deepEqual(preflight(reviewed, env), ['DRIVER_REVIEW_TEMPLATE_ID', 'DRIVER_REVIEW_TEMPLATE_FIELDS'])
  const mapping = {
    DRIVER_REVIEW_TEMPLATE_ID: 'review',
    DRIVER_REVIEW_TEMPLATE_FIELDS: '{"phrase1":"result"}',
  }
  assert.deepEqual(preflight(reviewed, { ...env, ...mapping }), [])
  assert.deepEqual(preflight(client, { ...env, ...mapping }), ['DRIVER_REVIEW_TEMPLATE_ID'])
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
  const { SMS_GATEWAY_URL: _url, SMS_GATEWAY_TOKEN: _token, ...base } = env
  const tencent = {
    ...base,
    SMS_PROVIDER: 'tencent',
    SMS_SECRET_ID: 'fixture-id',
    SMS_SECRET_KEY: 'fixture-key',
    SMS_SDK_APP_ID: '1400006666',
    SMS_SIGN_NAME: '测试',
    SMS_TEMPLATE_ID: '1110',
  }
  assert.deepEqual(preflight(client, tencent), [])
  assert.deepEqual(preflight(client, { ...tencent, SMS_SECRET_KEY: ' ', SMS_TEMPLATE_ID: 'abc' }), [
    'SMS_SECRET_KEY',
    'SMS_TEMPLATE_ID',
  ])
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
  checkMedia(root)
  for (const file of ['logo.png', 'flower.png', 'driver.png', 'taxi.svg', 'skyline.svg'])
    assert.deepEqual(
      fs.readFileSync(path.join(root, 'assets', file)),
      fs.readFileSync('shared/assets/' + file),
    )
  assert.deepEqual(fs.readdirSync(path.join(root, 'shared')).sort(), ['contracts', 'domain'])
})
