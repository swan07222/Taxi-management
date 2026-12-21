const fs = require('node:fs')
const writeChanged = require('./write-changed.cjs')
const { clientRoot } = require('./wechat-project.cjs')

// WeChat and each server deployment can only read files inside their own package.
// Copy only public types, rules and artwork into the Mini Program.
function sync(source, target) {
  writeChanged(target, fs.readFileSync(source))
}

const domain = ['dispatch', 'vehicle', 'documents', 'fare', 'areas', 'quality']
for (const file of ['contracts/orders.ts', ...domain.map((name) => 'domain/' + name + '.ts')])
  sync('shared/' + file, clientRoot + 'shared/' + file)
for (const file of ['flower.png', 'logo.png', 'skyline.svg', 'taxi.svg'])
  sync('shared/assets/' + file, clientRoot + 'assets/' + file)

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
