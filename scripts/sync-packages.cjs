const fs = require('node:fs')
const path = require('node:path')
const writeChanged = require('./write-changed.cjs')
const { clientRoot } = require('./wechat-project.cjs')

// WeChat and each server deployment can only read files inside their own package.
// Copy only public types, rules and artwork into the Mini Program.
function sync(source, target) {
  writeChanged(target, fs.readFileSync(source))
}

const domain = ['dispatch', 'vehicle', 'documents', 'fare', 'areas', 'quality']

// The Mini Program receives only the domain modules its own code or the order contract imports,
// so server-only rules (service areas, dispatch ranking) stay out of the client package.
function clientSources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory())
      return ['shared', 'node_modules', 'miniprogram_npm'].includes(entry.name) && dir === clientRoot
        ? []
        : clientSources(file)
    return entry.name.endsWith('.ts') ? [fs.readFileSync(file, 'utf8')] : []
  })
}
const imported = new Set()
for (const source of [...clientSources(clientRoot), fs.readFileSync('shared/contracts/orders.ts', 'utf8')])
  for (const [, name] of source.matchAll(/\/domain\/(\w+)['"]/g)) imported.add(name)
sync('shared/contracts/orders.ts', clientRoot + 'shared/contracts/orders.ts')
for (const name of domain) {
  const target = clientRoot + 'shared/domain/' + name + '.ts'
  if (imported.has(name)) sync('shared/domain/' + name + '.ts', target)
  else fs.rmSync(target, { force: true })
}
for (const file of ['flower.png', 'logo.png', 'skyline.svg', 'taxi.svg'])
  sync('shared/assets/' + file, clientRoot + 'assets/' + file)
// Presentation only. Neither API needs the festival schedule or its artwork.
sync('shared/domain/holidays.ts', clientRoot + 'shared/domain/holidays.ts')
for (const file of fs.readdirSync('shared/assets/holidays')) {
  if (/^[a-z-]+\.jpg$/.test(file))
    sync('shared/assets/holidays/' + file, clientRoot + 'assets/holidays/' + file)
}

const compiled = '.test-build/strict/'
for (const unit of ['orders', 'admin']) {
  const dest = 'backend/cloudfunctions/' + unit + '/'
  // The staff service has its own dispatch.js (the live map snapshot), so it skips the shared one.
  for (const name of domain)
    if (unit === 'orders' || name !== 'dispatch')
      sync(compiled + 'shared/domain/' + name + '.js', dest + name + '.js')
  sync(compiled + 'backend/common/contracts.js', dest + 'contracts.js')
  sync('backend/common/postgres.cjs', dest + 'postgres.cjs')
}
sync('backend/common/postgres.cjs', 'backend/realtime/postgres.cjs')
