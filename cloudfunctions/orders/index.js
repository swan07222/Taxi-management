// @ts-check
const crypto = require('node:crypto')
const cloud = require('wx-server-sdk')
const { connect } = require('./postgres.cjs')
const { ticket } = require('./realtime')
let database
const { member, history, feedback } = require('./account')
const { validCommand, knownAction } = require('./contracts')
const { handle } = require('./service')
const { check } = require('./errors')
const { acceptance } = require('./terms')
const { login, acceptTerms, bindPhone } = require('./session')
const { deleteAccount } = require('./deletion')
const { sweep } = require('./maintenance')
const { apply } = require('./drivers')
const { sendCode } = require('./sms')
const { duty, report, nearby, driverAlert } = require('./fleet')
const { alertDrivers, deliver, retryNotifications } = require('./notifications')
const { reverse } = require('./integrations')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })

// One JSON line per request. Search the CloudBase log by requestId; openids are hashed.
function log(level, entry) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), ...entry })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}
const actor = (uid) => (uid ? crypto.createHash('sha256').update(uid).digest('hex').slice(0, 12) : '')

async function route(db, uid, input, wechat = cloud, sms = undefined) {
  check(validCommand(input), '请求参数无效', 'INVALID')
  switch (input.action) {
    case 'login':
      return login(db, uid)
    case 'acceptTerms':
      return acceptTerms(db, uid, input)
    case 'sendCode':
      acceptance(input, Date.now())
      return sendCode(db, uid, input.phone, sms)
    case 'bindPhone':
      return bindPhone(db, uid, input)
    case 'apply':
      return apply(db, uid, input)
    case 'deleteAccount':
      return deleteAccount(db, uid)
    case 'duty':
      return duty(db, uid, input)
    case 'driverAlert':
      return driverAlert(db, uid)
    case 'report':
      return report(db, uid, input.location)
    case 'nearby':
    case 'availability':
      return nearby(db, uid, input)
    case 'reverse':
      await member(db, uid)
      return reverse(input.location)
    case 'history':
      return history(db, uid, input)
    case 'feedback':
      return feedback(db, uid, input)
    default: {
      if (input.action === 'get') {
        // Read the user, order and contacts from one consistent snapshot. Only
        // an overdue pending order needs a second pass in a write transaction.
        const view = await db.runTransaction((repo) => handle(repo, uid, input), { readOnly: true })
        if (view) return view
      }
      /** @type {{ id: string, status: string, createdAt: number, expiresAt: number, notify?: boolean }} */
      const response = await db.runTransaction((repo) => handle(repo, uid, input))
      if (input.action === 'create' && response.status === 'pending') {
        try {
          await alertDrivers(wechat, db, response.id)
        } catch {
          log('warn', { event: 'driver.alert.failed', order: response.id })
        }
      }
      if (response.notify) {
        delete response.notify
        try {
          await deliver(wechat, db, response.id)
        } catch (error) {
          log('warn', { event: 'notify.failed', order: response.id, reason: error?.errCode || error?.name })
        }
      }
      return response
    }
  }
}
exports.route = route
exports.sweep = sweep
exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  const requestId = context?.request_id || context?.requestId || crypto.randomUUID()
  if (!OPENID && event?.Type === 'Timer' && event.TriggerName === 'expireOrders') {
    const db = (database ||= connect())
    const [maintenance, notifications] = await Promise.allSettled([sweep(db), retryNotifications(cloud, db)])
    const result = {
      ...(maintenance.status === 'fulfilled' ? maintenance.value : { failed: 1, cleanupFailed: 1 }),
      ...(notifications.status === 'fulfilled' ? notifications.value : { notificationFailures: 1 }),
    }
    const failed = result.failed || result.cleanupFailed || result.notificationFailures
    log(failed ? 'error' : 'remaining' in result && result.remaining ? 'warn' : 'info', {
      requestId,
      event: 'sweep',
      ...result,
    })
    if (maintenance.status === 'rejected' || notifications.status === 'rejected')
      throw Error('Scheduled maintenance failed')
    return result
  }
  const started = Date.now()
  const action = knownAction(event?.action) ? event.action : 'unknown'
  try {
    check(OPENID, '请先登录', 'UNAUTHENTICATED')
    const data = await route((database ||= connect()), OPENID, event)
    const ms = Date.now() - started
    log(ms >= 1000 ? 'warn' : 'info', {
      requestId,
      action,
      actor: actor(OPENID),
      ms,
      ok: true,
      slow: ms >= 1000,
      resultCount: Array.isArray(data) ? data.length : undefined,
    })
    return { ok: true, data, realtime: ticket(event, data), serverTime: Date.now() }
  } catch (error) {
    const business = !!error?.business
    const code = business ? error.code || 'FORBIDDEN' : 'INTERNAL'
    log(business ? 'info' : 'error', {
      requestId,
      action,
      actor: actor(OPENID),
      ms: Date.now() - started,
      ok: false,
      code,
      reason: business ? undefined : error?.errCode || error?.code || error?.name,
    })
    return {
      ok: false,
      code,
      message: business ? error.message : '操作失败，请稍后重试',
      requestId,
    }
  }
}
