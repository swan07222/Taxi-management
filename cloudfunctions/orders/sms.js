// @ts-check
// SMS phone verification. The provider key lives only in cloud function environment variables.
const crypto = require('node:crypto')
const { transact } = require('./repository')
const { check } = require('./errors')

const PHONE = /^1\d{10}$/
const TTL = 5 * 60000
const RESEND = 60000
const MAX_TRIES = 5
const DAILY_PER_USER = 10
const DAILY_PER_PHONE = 10

// Shared test account (testing, WeChat review): that number never gets an SMS, skips rate limits
// and accepts only its fixed code. Outside production it defaults to 1234567890 / 123456; in
// production it is on only when TEST_PHONE and TEST_CODE are set. TEST_PHONE=off turns it off.
const TEST_DEFAULT = { phone: '1234567890', code: '123456' }
function testAccount() {
  const prod = process.env.APP_ENV === 'prod'
  const phone = process.env.TEST_PHONE || (prod ? '' : TEST_DEFAULT.phone)
  const code = process.env.TEST_CODE || (prod ? '' : TEST_DEFAULT.code)
  return /^\d{10,11}$/.test(phone) && /^\d{6}$/.test(code) ? { phone, code } : null
}
const isTestPhone = (phone) => !!phone && testAccount()?.phone === phone
const validPhone = (phone) => typeof phone === 'string' && (PHONE.test(phone) || isTestPhone(phone))

function dayStart(now) {
  return Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
}
function secret() {
  const key = process.env.SMS_CODE_SECRET || ''
  check(Buffer.byteLength(key) >= 16, '短信服务尚未配置', 'NOT_CONFIGURED')
  return key
}
function digest(phone, code) {
  return crypto.createHmac('sha256', secret()).update(phone + ':' + code).digest('hex')
}
const phoneKey = (phone) => crypto.createHash('sha256').update('phone:' + phone).digest('hex').slice(0, 32)

/**
 * Providers send one message. Add the client's third-party SMS API as another entry and select it
 * with SMS_PROVIDER. Keys come from env vars such as SMS_API_KEY, never from the client.
 * @type {Record<string, (phone: string, code: string) => Promise<void>>}
 */
const providers = {
  // Development only: writes the code to the cloud function log. Refused in production.
  async dev(phone, code) {
    check(process.env.APP_ENV !== 'prod', '短信服务尚未配置', 'NOT_CONFIGURED')
    console.log(JSON.stringify({ level: 'info', event: 'sms.dev', phone: phone.slice(-4), code }))
  },
}
function provider() {
  const send = providers[process.env.SMS_PROVIDER || '']
  check(send, '短信服务尚未配置', 'NOT_CONFIGURED')
  return send
}

/** @param {(phone: string, code: string) => Promise<void>} [send] */
async function sendCode(db, uid, phone, send) {
  check(validPhone(phone), '请输入正确的手机号', 'INVALID')
  if (isTestPhone(phone)) {
    await transact(db, async (repo) => {
      const user = await repo.read('users', uid)
      check(user && user.status === 'active', '账号不可用，请联系客服')
    })
    return { resendAfter: RESEND / 1000 }
  }
  const deliver = send || provider()
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
  const hash = digest(phone, code)
  await transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user && user.status === 'active', '账号不可用，请联系客服')
    const day = dayStart(now)
    const record = await repo.read('smsCodes', uid)
    if (record) {
      const wait = Math.ceil((record.sentAt + RESEND - now) / 1000)
      check(wait <= 0, '请 ' + wait + ' 秒后再获取验证码', 'RATE_LIMITED')
    }
    const userCount = record && record.day === day ? record.count : 0
    check(userCount < DAILY_PER_USER, '今日获取验证码次数已达上限', 'RATE_LIMITED')
    const key = phoneKey(phone)
    const daily = await repo.read('smsPhones', key)
    const phoneCount = daily && daily.day === day ? daily.count : 0
    check(phoneCount < DAILY_PER_PHONE, '该手机号今日获取次数已达上限', 'RATE_LIMITED')
    await repo.set('smsPhones', key, { day, count: phoneCount + 1 })
    await repo.set('smsCodes', uid, {
      phone,
      hash,
      tries: 0,
      sentAt: now,
      expiresAt: now + TTL,
      day,
      count: userCount + 1,
    })
  })
  try {
    await deliver(phone, code)
  } catch (error) {
    if (error && error.business) throw error
    console.error(JSON.stringify({ level: 'error', event: 'sms.failed', reason: error && error.name }))
    check(false, '短信发送失败，请稍后重试', 'INTERNAL')
  }
  return { resendAfter: RESEND / 1000 }
}

// Returns true once the code matches. A wrong code is counted and committed before the error.
async function consumeCode(db, uid, phone, code) {
  check(validPhone(phone), '请输入正确的手机号', 'INVALID')
  check(typeof code === 'string' && /^\d{6}$/.test(code), '请输入 6 位验证码', 'CODE_INVALID')
  if (isTestPhone(phone)) {
    check(code === testAccount()?.code, '验证码不正确', 'CODE_INVALID')
    return true
  }
  const outcome = await transact(db, async (repo, now) => {
    const record = await repo.read('smsCodes', uid)
    if (!record || record.phone !== phone || record.expiresAt <= now) return 'expired'
    if (record.tries >= MAX_TRIES) return 'locked'
    if (record.hash !== digest(phone, code)) {
      await repo.update('smsCodes', uid, { tries: record.tries + 1 })
      return 'wrong'
    }
    await repo.remove('smsCodes', uid)
    return 'ok'
  })
  check(outcome !== 'expired', '验证码已失效，请重新获取', 'CODE_INVALID')
  check(outcome !== 'locked', '错误次数过多，请重新获取验证码', 'CODE_INVALID')
  check(outcome !== 'wrong', '验证码不正确', 'CODE_INVALID')
  return true
}

module.exports = { sendCode, consumeCode, providers, dayStart, isTestPhone, validPhone, TTL, MAX_TRIES }
