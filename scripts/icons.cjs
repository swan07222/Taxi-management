// Writes miniprogram/assets/icons/<name>-<tone>[-dark].svg from components/app-icon/glyphs.ts.
// Run after editing glyphs.ts: npm run build && node scripts/icons.cjs
const fs = require('node:fs')
const { names, tones, svg } = require('../.test-build/components/app-icon/glyphs')
function files() {
  const out = {}
  for (const n of names)
    for (const [tone, c] of Object.entries(tones)) {
      out[`${n}-${tone}.svg`] = svg(n, c.light)
      out[`${n}-${tone}-dark.svg`] = svg(n, c.dark)
    }
  return out
}
module.exports = { files }
if (require.main === module) {
  const dir = 'miniprogram/assets/icons/'
  fs.mkdirSync(dir, { recursive: true })
  // A hand-authored asset may live alongside generated icons.
  let written = 0
  for (const [name, body] of Object.entries(files())) {
    const file = dir + name
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body) continue
    fs.writeFileSync(file, body)
    written++
  }
  console.log('Updated', written, 'icon files')
}
