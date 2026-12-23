// Offline check for production configuration. Never print credentials or make network calls.
const fs = require('node:fs')
const { publicConfig, configFile } = require('./release.cjs')

function preflight(client, env) {
  if (!client || typeof client !== 'object') client = {}
  const issues = []
  try {
    client = publicConfig(client)
  } catch {
    issues.push('Invalid or incomplete public Mini Program configuration')
  }
  const check = (ok, field) => {
    if (!ok) issues.push(field)
  }
  check(env.APP_ENV === 'prod', 'APP_ENV')
  const max = Number(env.PG_POOL_MAX ?? 4)
  check(Number.isSafeInteger(max) && max > 0, 'PG_POOL_MAX')
  for (const [field, protocols] of Object.entries({
    DATABASE_URL: ['postgresql:', 'postgres:'],
    REDIS_URL: ['rediss:'],
  })) {
    const uri = URL.canParse(env[field]) && new URL(env[field])
    check(
      uri &&
        protocols.includes(uri.protocol) &&
        uri.hostname &&
        !['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname) &&
        !uri.search &&
        !uri.hash &&
        uri.password,
      field,
    )
  }
  check(
    Buffer.byteLength(env.REALTIME_SECRET || '') >= 32 &&
      ![env.ADMIN_TOKEN_SECRET, env.SMS_CODE_SECRET].includes(env.REALTIME_SECRET),
    'REALTIME_SECRET',
  )
  if (env.SMS_DAILY_LIMIT !== undefined) {
    const limit = Number(env.SMS_DAILY_LIMIT)
    check(Number.isSafeInteger(limit) && limit > 0 && limit <= 2147483647, 'SMS_DAILY_LIMIT')
  }
  check(!env.TEST_CODE && (!env.TEST_PHONE || env.TEST_PHONE === 'off'), 'TEST_PHONE/TEST_CODE')
  check(['gateway', 'tencent'].includes(env.SMS_PROVIDER), 'SMS_PROVIDER')
  if (env.SMS_PROVIDER === 'tencent') {
    for (const key of ['SMS_SECRET_ID', 'SMS_SECRET_KEY', 'SMS_SIGN_NAME']) check(env[key]?.trim(), key)
    for (const key of ['SMS_SDK_APP_ID', 'SMS_TEMPLATE_ID']) check(/^\d+$/.test(env[key]?.trim() || ''), key)
  } else check(env.SMS_GATEWAY_TOKEN?.trim(), 'SMS_GATEWAY_TOKEN')
  check(Buffer.byteLength(env.SMS_CODE_SECRET || '') >= 16, 'SMS_CODE_SECRET')
  check(
    Buffer.byteLength(env.ADMIN_TOKEN_SECRET || '') >= 32 && env.ADMIN_TOKEN_SECRET !== env.SMS_CODE_SECRET,
    'ADMIN_TOKEN_SECRET',
  )
  const endpoint = URL.canParse(env.SMS_GATEWAY_URL) && new URL(env.SMS_GATEWAY_URL)
  check(
    env.SMS_PROVIDER === 'tencent' ||
      (endpoint && endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password),
    'SMS_GATEWAY_URL',
  )
  const origin = URL.canParse(env.ADMIN_ORIGIN) && new URL(env.ADMIN_ORIGIN)
  check(origin && origin.protocol === 'https:' && origin.origin === env.ADMIN_ORIGIN, 'ADMIN_ORIGIN')
  check(
    typeof client.termsVersion === 'string' &&
      env.TERMS_VERSION?.trim() &&
      env.TERMS_VERSION.trim() === client.termsVersion.trim(),
    'TERMS_VERSION',
  )
  if (env.PRIVACY_NUMBER_URL || env.PRIVACY_NUMBER_TOKEN || env.PRIVACY_REVOKE_URL) {
    for (const key of ['PRIVACY_NUMBER_URL', 'PRIVACY_REVOKE_URL'])
      check(/^https:\/\/[^/\s]+/.test(env[key] || ''), key)
    check(!!env.PRIVACY_NUMBER_TOKEN, 'PRIVACY_NUMBER_TOKEN')
  }
  const accepted =
    client.templates?.accepted || (typeof client.templateId === 'string' ? client.templateId.trim() : '')
  const ids = [
    accepted,
    client.templates?.arrived,
    client.templates?.closed,
    client.driverTemplateId,
    client.reviewTemplateId,
  ].filter(Boolean)
  check(new Set(ids).size === ids.length, 'Duplicate template IDs')
  check(
    /^cloud:\/\/[\w.-]+$/.test(env.PAPER_STORAGE_ROOT || '') &&
      env.PAPER_STORAGE_ROOT.startsWith('cloud://' + client.environment + '.'),
    'PAPER_STORAGE_ROOT',
  )
  check(env.ACCEPT_TEMPLATE_ID && env.ACCEPT_TEMPLATE_ID === accepted, 'ACCEPT_TEMPLATE_ID')
  // 司机已到达 and 叫车结果 notices are optional, but the client and the server must agree on them.
  for (const [event, key] of [
    ['arrived', 'ARRIVE'],
    ['closed', 'CLOSED'],
  ]) {
    const id = client.templates?.[event] || ''
    if (!id && !env[key + '_TEMPLATE_ID']) continue
    check(id && id === env[key + '_TEMPLATE_ID'], key + '_TEMPLATE_ID')
    let mapped
    try {
      mapped = JSON.parse(env[key + '_TEMPLATE_FIELDS'] || '{}')
    } catch {
      mapped = null
    }
    check(
      mapped &&
        typeof mapped === 'object' &&
        !Array.isArray(mapped) &&
        Object.keys(mapped).length > 0 &&
        Object.values(mapped).every((value) =>
          ['name', 'plate', 'pickup', 'status', 'phone', 'reason'].includes(value),
        ),
      key + '_TEMPLATE_FIELDS',
    )
  }
  if (client.driverTemplateId || env.DRIVER_TEMPLATE_ID) {
    check(
      client.driverTemplateId &&
        client.driverTemplateId === env.DRIVER_TEMPLATE_ID &&
        env.DRIVER_TEMPLATE_ID !== accepted,
      'DRIVER_TEMPLATE_ID',
    )
    check(/^thing[0-9]+$/.test(env.DRIVER_TEMPLATE_FIELD || ''), 'DRIVER_TEMPLATE_FIELD')
  }
  if (client.reviewTemplateId || env.DRIVER_REVIEW_TEMPLATE_ID) {
    check(
      client.reviewTemplateId && client.reviewTemplateId === env.DRIVER_REVIEW_TEMPLATE_ID,
      'DRIVER_REVIEW_TEMPLATE_ID',
    )
    let mapped
    try {
      mapped = JSON.parse(env.DRIVER_REVIEW_TEMPLATE_FIELDS || '{}')
    } catch {
      mapped = null
    }
    check(
      mapped &&
        typeof mapped === 'object' &&
        !Array.isArray(mapped) &&
        Object.keys(mapped).length > 0 &&
        Object.values(mapped).every((value) => ['result', 'reason'].includes(value)),
      'DRIVER_REVIEW_TEMPLATE_FIELDS',
    )
  }
  let fields
  try {
    fields = JSON.parse(env.ACCEPT_TEMPLATE_FIELDS || '{}')
  } catch {
    fields = null
  }
  check(
    fields &&
      typeof fields === 'object' &&
      !Array.isArray(fields) &&
      Object.keys(fields).length &&
      Object.values(fields).every((key) => ['name', 'plate', 'pickup', 'phone', 'status'].includes(key)),
    'ACCEPT_TEMPLATE_FIELDS',
  )
  return issues
}
if (require.main === module) {
  const file = configFile('prod')
  let config = {}
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    console.error('Missing or unreadable ' + file)
  }
  const issues = preflight(config || {}, process.env)
  for (const issue of issues) console.error('Check ' + issue)
  if (issues.length) process.exitCode = 1
  else console.log('Local configuration checks passed. Live services and devices remain unverified.')
}
module.exports = { preflight }
