// Produce an isolated, uploadable WeChat tree. Never alter the currently open simulator project.
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { clientRoot, standaloneProject } = require('./wechat-project.cjs')
function publicConfig(input) {
  const {
    appId,
    environment,
    templateId,
    realtimeUrl,
    background,
    agreement,
    privacyPolicy,
    termsVersion,
    voice = false,
  } = input
  const live = URL.canParse(realtimeUrl) && new URL(realtimeUrl)
  if (
    !live ||
    live.protocol !== 'wss:' ||
    live.username ||
    live.password ||
    live.search ||
    live.hash ||
    live.pathname !== '/live'
  )
    throw Error('Expected wss://host/live in realtimeUrl')
  if (appId !== require('../project.config.json').appid) throw Error('Unexpected Mini Program AppID')
  for (const [key, value] of Object.entries({
    environment,
    templateId,
    agreement,
    privacyPolicy,
    termsVersion,
  })) {
    if (typeof value !== 'string' || !value.trim())
      throw Error('Missing ' + key + ' in deployment.local.json')
  }
  if (typeof background !== 'boolean' || typeof voice !== 'boolean')
    throw Error('Expected boolean configuration')
  if (input.driverTemplateId !== undefined && typeof input.driverTemplateId !== 'string')
    throw Error('Invalid driver template')
  if (input.reviewTemplateId !== undefined && typeof input.reviewTemplateId !== 'string')
    throw Error('Invalid review template')
  // Optional per-event passenger templates; 接单 falls back to templateId.
  const given = input.templates ?? {}
  if (typeof given !== 'object' || Array.isArray(given)) throw Error('Invalid templates')
  const templates = Object.fromEntries(
    ['accepted', 'arrived', 'closed'].map((event) => {
      const id = given[event] ?? ''
      if (typeof id !== 'string') throw Error('Invalid template for ' + event)
      return [event, id.trim()]
    }),
  )
  return {
    driverTemplateId: input.driverTemplateId?.trim() || '',
    reviewTemplateId: input.reviewTemplateId?.trim() || '',
    templates,
    appId,
    environment,
    templateId,
    realtimeUrl,
    background,
    agreement,
    voice,
    privacyPolicy,
    termsVersion: termsVersion.trim(),
  }
}
// A failed check must not leave a half-built folder that looks like a release to upload.
function stage(input, out) {
  if (fs.existsSync(out)) throw Error('Select an unused version directory')
  try {
    return fill(input, out)
  } catch (error) {
    fs.rmSync(out, { recursive: true, force: true })
    throw error
  }
}
function fill(input, out) {
  const config = publicConfig(input)
  const project = standaloneProject()
  const client = path.join(out, project.miniprogramRoot)
  const put = (name, value) =>
    fs.writeFileSync(path.join(out, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  const excluded = new Set([
    'node_modules',
    'demo.ts',
    'local.ts',
    'runtime.ts',
    'package.json',
    'package-lock.json',
    'config.ts',
  ])
  // Never follow a local link or put editor files, dotfiles or credentials in the upload.
  const extensions = new Set([
    '.js',
    '.ts',
    '.json',
    '.wxss',
    '.wxml',
    '.wxs',
    '.svg',
    '.png',
    '.jpg',
    '.mp3',
  ])
  fs.cpSync(clientRoot, client, {
    recursive: true,
    filter(file) {
      const name = path.basename(file)
      if (name.startsWith('.') || excluded.has(name) || name.endsWith('.local.json')) return false
      const stat = fs.lstatSync(file)
      if (stat.isSymbolicLink()) throw Error('Unexpected symbolic link in Mini Program')
      return stat.isDirectory() || name === 'LICENSE' || extensions.has(path.extname(name))
    },
  })
  if (!fs.existsSync(path.join(client, 'miniprogram_npm/tdesign-miniprogram/button/button.js')))
    throw Error('Run npm run components first')
  const manifest = JSON.parse(fs.readFileSync(path.join(client, 'app.json'), 'utf8'))
  if (config.background) {
    manifest.requiredPrivateInfos.push('startLocationUpdateBackground')
    manifest.requiredBackgroundModes = ['location']
  }
  // Spoken call alerts. Add 微信同声传译 under 设置 → 第三方设置 → 插件管理 before enabling.
  if (config.voice) manifest.plugins = { WechatSI: { version: '0.3.5', provider: 'wx069ba97219f66d99' } }
  put(project.miniprogramRoot + 'app.json', manifest)
  put(project.miniprogramRoot + 'config.ts', 'export const config = ' + JSON.stringify(config) + '\n')
  put(
    project.miniprogramRoot + 'services/runtime.ts',
    "import type {Simulator} from './simulator'\nexport const simulator:Simulator|null=null\n",
  )
  put('project.config.json', project)
  const files = ts.sys.readDirectory(client, ['.ts'], ['node_modules', 'miniprogram_npm'])
  const program = ts.createProgram(files, {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2019,
    module: ts.ModuleKind.CommonJS,
    types: ['miniprogram-api-typings'],
  })
  const errors = ts.getPreEmitDiagnostics(program)
  if (errors.length)
    throw Error(
      ts.formatDiagnostics(errors, {
        getCanonicalFileName: (x) => x,
        getCurrentDirectory: process.cwd,
        getNewLine: () => '\n',
      }),
    )
  const bytes = ts.sys
    .readDirectory(client, [...extensions])
    .reduce((sum, file) => sum + fs.statSync(file).size, 0)
  if (bytes >= 2000000) throw Error('Source package exceeds 2 MB')
  return bytes
}
// Usage: npm run package:wechat -- dev|prod   (reads deployment.<env>.local.json)
// Each environment is a separate CloudBase environment, so testing never touches production data.
function configFile(env) {
  if (!env) return 'deployment.local.json'
  if (!/^(dev|prod)$/.test(env)) throw Error('Environment must be dev or prod')
  return 'deployment.' + env + '.local.json'
}
if (require.main === module) {
  const env = process.argv[2]
  const file = configFile(env)
  if (!fs.existsSync(file))
    throw Error('Copy deployment.example.json to ' + file + ' and supply approved settings first')
  const out = path.join('release', 'wechat-' + (env || 'default') + '-' + Date.now())
  console.log(out, stage(JSON.parse(fs.readFileSync(file, 'utf8')), out), 'source bytes')
}
module.exports = { stage, publicConfig, configFile }
