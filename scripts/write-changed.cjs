const fs = require('node:fs')
const path = require('node:path')

// Avoid triggering a DevTools recompile when a generated file is already current.
module.exports = function writeChanged(target, data) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
  if (fs.existsSync(target) && bytes.equals(fs.readFileSync(target))) return false
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, bytes)
  return true
}
