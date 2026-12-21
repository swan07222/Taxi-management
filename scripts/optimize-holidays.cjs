// Optional asset preparation. Normal builds consume the checked-in results without Sharp.
const fs = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')
const { clientRoot } = require('./wechat-project.cjs')
const writeChanged = require('./write-changed.cjs')

async function prepare() {
  const source = 'shared/assets/holidays'
  const target = path.join(clientRoot, 'assets/holidays')
  const files = fs.readdirSync(source)
  // Every original must become a Mini Program asset; a name we would skip is an error, not a gap.
  const odd = files.filter((file) => !/^[a-z0-9-]+\.jpg$/.test(file))
  if (odd.length) throw Error('Unexpected holiday image names: ' + odd.join(', '))
  // Drop optimized copies whose original was removed.
  for (const file of fs.existsSync(target) ? fs.readdirSync(target) : [])
    if (!files.includes(file)) fs.rmSync(path.join(target, file))
  let total = 0
  for (const file of files) {
    const image = await sharp(path.join(source, file))
      .resize({ width: 288, withoutEnlargement: true })
      .jpeg({ quality: 60, mozjpeg: true })
      .toBuffer()
    writeChanged(path.join(target, file), image)
    total += image.length
  }
  console.log('Mini Program holiday JPEG bytes', total)
}
prepare().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
