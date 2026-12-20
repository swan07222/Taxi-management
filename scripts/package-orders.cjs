const fs = require('node:fs')
function sync(source, target) {
  const compiled = fs.readFileSync(source)
  if (!fs.existsSync(target) || !compiled.equals(fs.readFileSync(target))) fs.writeFileSync(target, compiled)
}
sync('.test-build/services/dispatch.js', 'cloudfunctions/orders/dispatch.js')
for (const unit of ['orders', 'admin']) {
  sync('.test-build/strict/shared/contracts.js', 'cloudfunctions/' + unit + '/contracts.js')
  sync('shared/postgres.cjs', 'cloudfunctions/' + unit + '/postgres.cjs')
}
sync('shared/postgres.cjs', 'realtime/postgres.cjs')
