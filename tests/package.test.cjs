const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const { stage, publicConfig } = require('../scripts/release.cjs')
const example = require('../deployment.example.json')
test('release refuses empty client configuration', () => assert.throws(() => publicConfig(example)))
test('isolated production package has no simulator, credentials or sample map', () => {
  const dir = fs.mkdtempSync('.test-build/check-')
  const out = path.join(dir, 'app')
  const bytes = stage(
    {
      ...example,
      templateId: 'test-template',
      environment: 'test-env',
      agreement: '测试协议',
      background: true,
      voice: true,
      secret: 'never-copy',
    },
    out,
  )
  const root = path.join(out, 'miniprogram')
  assert.ok(bytes < 2000000)
  for (const p of ['services/local.ts', 'services/demo.ts', 'node_modules'])
    assert.ok(!fs.existsSync(path.join(root, p)))
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  assert.ok(!read('config.ts').includes('never-copy'))
  // Pages never branch on demo mode: only the data and device adapters know about it.
  for (const page of ['entry', 'passenger', 'driver', 'apply', 'account'])
    assert.ok(!/demo|simulator/.test(read('pages/' + page + '/index.wxml')), page)
  assert.ok(read('services/runtime.ts').includes('simulator:Simulator|null=null'))
  const manifest = JSON.parse(read('app.json'))
  assert.ok(manifest.requiredPrivateInfos.includes('startLocationUpdateBackground'))
  assert.equal(manifest.plugins.WechatSI.provider, 'wx069ba97219f66d99')
  assert.ok(read('config.ts').includes('"voice":true'))
  assert.deepEqual(
    fs.readFileSync(path.join(root, 'assets/logo.png')),
    fs.readFileSync('admin/public/logo.png'),
  )
})
