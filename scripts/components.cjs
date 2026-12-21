// Offline alternative to Developer Tools "Build npm". Copy only referenced TDesign files.
const fs = require('node:fs'),
  path = require('node:path'),
  ts = require('typescript')
const { clientRoot } = require('./wechat-project.cjs')
const writeChanged = require('./write-changed.cjs')
const base = clientRoot + 'node_modules/tdesign-miniprogram/'
const root = base + 'miniprogram_dist/',
  dest = clientRoot + 'miniprogram_npm/tdesign-miniprogram/'
const seen = new Set()
function copy(file) {
  if (seen.has(file)) return
  seen.add(file)
  let body = fs.readFileSync(root + file, 'utf8')
  const dir = path.posix.dirname(file),
    relative = (name) => path.posix.join(dir, name)
  if (file.endsWith('.js')) {
    body = ts.transpileModule(body, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 },
    }).outputText
    body = body.replace(
      /require\("tslib"\)/g,
      'require("' + path.posix.relative(dir, 'miniprogram_npm/tslib/index') + '")',
    )
    for (const [, name] of body.matchAll(/require\("([^"]+)"\)/g)) copy(relative(name) + '.js')
  }
  if (file.endsWith('.json'))
    for (const name of Object.values(JSON.parse(body).usingComponents || {})) component(relative(name))
  if (/\.wx(ss|ml|s)$/.test(file))
    for (const [, name] of body.matchAll(/(?:@import\s*|src=)["']([^"']+\.wx(?:ss|ml|s))["']/g))
      copy(relative(name))
  writeChanged(dest + file, body)
}
function component(name) {
  for (const ext of ['json', 'js', 'wxml', 'wxss']) copy(name + '.' + ext)
}
component('button/button')
writeChanged(dest + 'LICENSE', fs.readFileSync(base + 'LICENSE'))
console.log('Packaged', seen.size, 'TDesign files')
