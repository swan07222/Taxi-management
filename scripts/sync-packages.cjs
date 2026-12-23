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
for (const file of ['driver.png', 'flower.png', 'logo.png', 'skyline.svg', 'taxi.svg'])
  sync('shared/assets/' + file, clientRoot + 'assets/' + file)
// The Mini Program tracks its own optimized JPEGs. Never replace them with the website originals.
sync('shared/domain/holidays.ts', clientRoot + 'shared/domain/holidays.ts')

// Each server package reads the compiled rules and server modules from its own shared/ folder. Everything
// in there is generated, so a file that is no longer copied is removed.
const compiled = '.test-build/strict/'
const rules = [
  ...domain.map((name) => [compiled + 'shared/domain/' + name + '.js', name + '.js']),
  [compiled + 'backend/common/contracts.js', 'contracts.js'],
  ['backend/common/counters.cjs', 'counters.cjs'],
  ['backend/common/records.cjs', 'records.cjs'],
]
const postgres = fs
  .readdirSync('backend/common/postgres')
  .map((name) => ['backend/common/postgres/' + name, 'postgres/' + name])
function mirror(dest, entries) {
  for (const [source, name] of entries) sync(source, dest + name)
  const kept = new Set(entries.map(([, name]) => path.normalize(name)))
  for (const entry of fs.readdirSync(dest, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name)
    if (entry.isFile() && !kept.has(path.relative(dest, file))) fs.rmSync(file)
  }
}
for (const unit of ['orders', 'admin'])
  mirror('backend/cloudfunctions/' + unit + '/shared/', [...rules, ...postgres])
mirror('backend/realtime/shared/', postgres)
