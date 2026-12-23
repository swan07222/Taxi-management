// @ts-check
// SMS phone verification. The provider key lives only in cloud function environment variables.
const { dayStart } = require('../shared/contracts')
const crypto = require('node:crypto')
const { transact } = require('../core/repository')
const { check } = require('../core/errors')

const PHONE = /^1\d{10}$/
const TTL = 5 * 60000
const RESEND = 60000
const MAX_TRIES = 5
const DAILY_PER_USER = 10
const DAILY_PER_PHONE = 10

// Test accounts are restricted to an explicitly selected non-production environment.
function testAccount() {
  const env = process.env.APP_ENV
  if (env !== 'dev' && env !== 'review') return null
  const phone = process.env.TEST_PHONE || (env === 'dev' ? '1234567890' : '')
  const code = process.env.TEST_CODE || (env === 'dev' ? '123456' : '')
  return /^\d{10,11}$/.test(phone) && /^\d{6}$/.test(code) ? { phone, code } : null
}
const isTestPhone = (phone) => !!phone && testAccount()?.phone === phone
const validPhone = (phone) => typeof phone === 'string' && (PHONE.test(phone) || isTestPhone(phone))

function secret() {
  const key = process.env.SMS_CODE_SECRET || ''
  check(Buffer.byteLength(key) >= 16, '短信服务尚未配置', 'NOT_CONFIGURED')
  return key
}
function digest(phone, code) {
  return crypto
    .createHmac('sha256', secret())
    .update(phone + ':' + code)
    .digest('hex')
}
const phoneKey = (phone) =>
  crypto
    .createHash('sha256')
    .update('phone:' + phone)
    .digest('hex')
    .slice(0, 32)

const TENCENT_HOST = 'sms.tencentcloudapi.com'
const JSON_TYPE = 'application/json; charset=utf-8'
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest()
// Tencent Cloud API v3 signature (TC3-HMAC-SHA256) for a SendSms body. The date is UTC.
function tencentAuthorization(id, key, timestamp, body) {
  const signed = 'content-type;host;x-tc-action'
  const headers = 'content-type:' + JSON_TYPE + '\nhost:' + TENCENT_HOST + '\nx-tc-action:sendsms\n'
  const request = ['POST', '/', '', headers, signed, sha256(body)].join('\n')
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const scope = date + '/sms/tc3_request'
  const text = ['TC3-HMAC-SHA256', timestamp, scope, sha256(request)].join('\n')
  const signing = hmac(hmac(hmac('TC3' + key, date), 'sms'), 'tc3_request')
  const signature = hmac(signing, text).toString('hex')
  return `TC3-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${signed}, Signature=${signature}`
}
// Keep only the provider's error code for the log. Its message can repeat the phone number.
function tencentFailure(code) {
  const error = Error('Tencent SMS rejected request')
  error.name = typeof code === 'string' && /^[\w.]{1,100}$/.test(code) ? code : 'TencentSmsError'
  return error
}

/** @type {Record<string, (phone: string, code: string) => Promise<void>>} */
const providers = {
  async gateway(phone, code) {
    const url = process.env.SMS_GATEWAY_URL
    const token = process.env.SMS_GATEWAY_TOKEN
    check(url && token && URL.canParse(url), '短信服务尚未配置', 'NOT_CONFIGURED')
    const endpoint = new URL(url)
    check(
      endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password,
      '短信服务尚未配置',
      'NOT_CONFIGURED',
    )
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ phone, code }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('SMS gateway rejected request')
    }
    if ((await response.json())?.accepted !== true)
      throw Error('SMS gateway did not confirm delivery request')
  },
  // Tencent Cloud SMS, mainland numbers. The approved template must take the code as its only variable.
  async tencent(phone, code) {
    const [id, key, app, sign, template] = [
      'SMS_SECRET_ID',
      'SMS_SECRET_KEY',
      'SMS_SDK_APP_ID',
      'SMS_SIGN_NAME',
      'SMS_TEMPLATE_ID',
    ].map((name) => (process.env[name] || '').trim())
    check(id && key && app && sign && template, '短信服务尚未配置', 'NOT_CONFIGURED')
    const body = JSON.stringify({
      PhoneNumberSet: ['+86' + phone],
      SmsSdkAppId: app,
      SignName: sign,
      TemplateId: template,
      TemplateParamSet: [code],
    })
    const timestamp = Math.floor(Date.now() / 1000)
    const response = await fetch('https://' + TENCENT_HOST + '/', {
      method: 'POST',
      headers: {
        'Content-Type': JSON_TYPE,
        Authorization: tencentAuthorization(id, key, timestamp, body),
        'X-TC-Action': 'SendSms',
        'X-TC-Version': '2021-01-11',
        'X-TC-Timestamp': String(timestamp),
        'X-TC-Region': (process.env.SMS_REGION || '').trim() || 'ap-guangzhou',
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw tencentFailure('Http' + response.status)
    }
    // Tencent answers HTTP 200 even when it refuses the request or this number.
    const result = (await response.json())?.Response
    const status = result?.SendStatusSet?.[0]?.Code
    if (result?.Error || status !== 'Ok') throw tencentFailure(result?.Error?.Code || status)
  },
  // Development only: writes the code to the cloud function log. Refused in production.
  async dev(_phone, code) {
    check(process.env.APP_ENV === 'dev', '短信服务尚未配置', 'NOT_CONFIGURED')
    console.log(JSON.stringify({ level: 'info', event: 'sms.dev', code }))
  },
}
function provider() {
  const name = process.env.SMS_PROVIDER || ''
  check(Object.hasOwn(providers, name), '短信服务尚未配置', 'NOT_CONFIGURED')
  return providers[name]
}

// Applies every limit and stores the challenge in one transaction, before anything is sent.
async function reserve(db, uid, phone, hash, challenge) {
  await transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(!user || user.status === 'active', '账号不可用，请联系客服')
    const day = dayStart(now)
    const record = await repo.read('smsCodes', uid)
    if (record) {
      const wait = Math.ceil((record.sentAt + RESEND - now) / 1000)
      check(wait <= 0, '请 ' + wait + ' 秒后再获取验证码', 'RATE_LIMITED')
    }
    const userCount = record && record.day === day ? record.count : 0
    check(userCount < DAILY_PER_USER, '今日获取验证码次数已达上限', 'RATE_LIMITED')
    check(!user?.phone, '手机号已绑定，请重新登录', 'INVALID')
    const key = phoneKey(phone)
    const daily = await repo.read('smsPhones', key)
    if (daily?.sentAt) {
      const wait = Math.ceil((daily.sentAt + RESEND - now) / 1000)
      check(wait <= 0, '请 ' + wait + ' 秒后再获取验证码', 'RATE_LIMITED')
    }
    const phoneCount = daily && daily.day === day ? daily.count : 0
    check(phoneCount < DAILY_PER_PHONE, '该手机号今日获取次数已达上限', 'RATE_LIMITED')
    // The final lock before commit reserves one provider attempt, even if the
    // gateway later times out. Never perform an external send while holding it.
    if (process.env.SMS_DAILY_LIMIT !== undefined) {
      const limit = Number(process.env.SMS_DAILY_LIMIT)
      check(
        Number.isSafeInteger(limit) && limit > 0 && limit <= 2147483647,
        '短信服务尚未配置',
        'NOT_CONFIGURED',
      )
      const budget = await repo.read('smsBudget', String(day))
      const used = budget?.count || 0
      check(used < limit, '今日短信额度已用完，请稍后重试', 'RATE_LIMITED')
      await repo.set('smsBudget', String(day), { count: used + 1 })
    }
    await repo.set('smsPhones', key, {
      day,
      count: phoneCount + 1,
      sentAt: now,
      boundTo: daily?.boundTo || '',
    })
    await repo.set('smsCodes', uid, {
      phone,
      hash,
      challenge,
      tries: 0,
      sentAt: now,
      expiresAt: now + TTL,
      day,
      count: userCount + 1,
    })
  })
}

/** @param {(phone: string, code: string) => Promise<void>} [send] */
async function sendCode(db, uid, phone, send) {
  check(validPhone(phone), '请输入正确的手机号', 'INVALID')
  if (isTestPhone(phone)) {
    await transact(db, async (repo) => {
      const user = await repo.read('users', uid)
      check(!user || user.status === 'active', '账号不可用，请联系客服')
    })
    return { resendAfter: RESEND / 1000 }
  }
  const deliver = send || provider()
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
  const hash = digest(phone, code)
  const challenge = crypto.randomUUID()
  await reserve(db, uid, phone, hash, challenge)
  try {
    await deliver(phone, code)
  } catch (error) {
    // A late delivery failure must never invalidate a newer challenge.
    await transact(db, async (repo) => {
      const row = await repo.read('smsCodes', uid)
      if (row?.challenge === challenge) await clearChallenge(repo, uid, row)
    })
    if (error && error.business) throw error
    console.error(JSON.stringify({ level: 'error', event: 'sms.failed', reason: error && error.name }))
    check(false, '短信发送失败，请稍后重试', 'INTERNAL')
  }
  return { resendAfter: RESEND / 1000 }
}

function clearChallenge(repo, uid, { day, count, sentAt }) {
  return repo.set('smsCodes', uid, { day, count, sentAt })
}

// Return wrong attempts as values so the counter commits before the business error.
async function consumeCode(repo, now, uid, phone, code) {
  check(validPhone(phone), '请输入正确的手机号', 'INVALID')
  check(typeof code === 'string' && /^\d{6}$/.test(code), '请输入 6 位验证码', 'CODE_INVALID')
  if (isTestPhone(phone)) {
    check(code === testAccount()?.code, '验证码不正确', 'CODE_INVALID')
    return 'ok'
  }
  const record = await repo.read('smsCodes', uid)
  if (!record || record.phone !== phone || record.expiresAt <= now) return 'expired'
  if (record.tries >= MAX_TRIES) return 'locked'
  if (record.hash !== digest(phone, code)) {
    await repo.update('smsCodes', uid, { tries: record.tries + 1 })
    return 'wrong'
  }
  // Invalidate the challenge without resetting the daily quota or resend window.
  await clearChallenge(repo, uid, record)
  return 'ok'
}
function requireVerified(outcome) {
  check(outcome !== 'expired', '验证码已失效，请重新获取', 'CODE_INVALID')
  check(outcome !== 'locked', '错误次数过多，请重新获取验证码', 'CODE_INVALID')
  check(outcome !== 'wrong', '验证码不正确', 'CODE_INVALID')
  check(outcome === 'ok', '验证码无效', 'CODE_INVALID')
}

module.exports = {
  phoneKey,
  sendCode,
  consumeCode,
  requireVerified,
  isTestPhone,
  validPhone,
  tencentAuthorization,
}
