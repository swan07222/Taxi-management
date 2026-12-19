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
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const all = files()
  for (const [f, body] of Object.entries(all)) fs.writeFileSync(dir + f, body)
  console.log('Wrote', Object.keys(all).length, 'icon files')
}
