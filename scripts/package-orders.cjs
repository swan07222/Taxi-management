const fs = require('node:fs')
fs.copyFileSync('.test-build/services/dispatch.js', 'cloudfunctions/orders/dispatch.js')
