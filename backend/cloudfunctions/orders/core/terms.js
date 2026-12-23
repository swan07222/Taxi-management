const { check } = require('./errors')

// One version identifies the pair of documents shipped in a release.
function version() {
  const value = process.env.TERMS_VERSION?.trim()
  check(value, '平台协议尚未配置', 'NOT_CONFIGURED')
  return value
}
function acceptance(input, now) {
  const termsVersion = version()
  check(
    input.agreed === true && input.termsVersion === termsVersion,
    '请更新小程序并阅读、同意最新服务协议和隐私政策',
    'INVALID',
  )
  return { termsVersion, acceptedAt: now }
}
function current(user) {
  return !!user.acceptedAt && user.termsVersion === version()
}
function requireTerms(user) {
  check(current(user), '请重新打开小程序并同意最新协议', 'TERMS_REQUIRED')
}
module.exports = { acceptance, current, requireTerms }
