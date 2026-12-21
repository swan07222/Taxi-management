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
const { drainBindings } = require('./privacy')
const { sweep } = require('./maintenance')
const { reserveUpload } = require('./uploads')
const { apply, application } = require('./drivers')
const { profile, updateProfile, requestChange } = require('./profile')
const { sendCode } = require('./sms')
const { duty, report, nearby, driverAlert, pause } = require('./fleet')
const { dispatchTransaction, deliver, retryNotifications } = require('./notifications')
const { reverse } = require('./integrations')
const { decline, sweepAssignments } = require('./assign')
const { rate, complain, tickets, appeal, ratings, driverStats } = require('./reviews')
const extras = require('./extras')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })

// One JSON line per request. Search the CloudBase log by requestId; openids are hashed.
function log(level, entry) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), ...entry })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}
const actor = (uid) => (uid ? crypto.createHash('sha256').update(uid).digest('hex').slice(0, 12) : '')

// Unique indexes that back a business rule. Two simultaneous requests can both pass the check in
// code; the loser gets the same business error as a sequential retry would.
const uniqueRules = {
  one_complaint: '该订单已投诉，请勿重复提交',
  one_appeal: '已提交申诉，请勿重复提交',
  one_passenger_booking: '已有进行中的叫车，请刷新',
  decline_once: '已拒单',
  users_phone: '该手机号已绑定其他账号',
}
function businessError(error) {
  if (error?.code !== '23505' || !Object.hasOwn(uniqueRules, error.constraint)) return error
  return Object.assign(Error(uniqueRules[error.constraint]), { business: true, code: 'STATE_CHANGED' })
}
async function route(db, uid, input, wechat = cloud, sms = undefined) {
  try {
    return await perform(db, uid, input, wechat, sms)
  } catch (error) {
    throw businessError(error)
  }
}
async function perform(db, uid, input, wechat, sms) {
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
    case 'reserveUpload':
      return reserveUpload(db, uid, input)
    case 'apply':
      return apply(db, uid, input, wechat)
    case 'application':
      return application(db, uid)
    case 'profile':
      return profile(db, uid)
    case 'updateProfile':
      return updateProfile(db, uid, input, wechat)
    case 'requestChange':
      return requestChange(db, uid, input, wechat)
    case 'deleteAccount':
      return deleteAccount(db, uid, wechat)
    case 'duty':
      return duty(db, uid, input, wechat)
    case 'pause':
      return pause(db, uid, input, wechat)
    case 'driverAlert':
      return driverAlert(db, uid)
    case 'report':
      return report(db, uid, input.location)
    case 'nearby':
    case 'availability':
      return nearby(db, uid, input)
    case 'reverse':
      await member(db, uid)
      return reverse(input.location, uid, db)
    case 'history':
      return history(db, uid, input)
    case 'feedback':
      return feedback(db, uid, input)
    case 'decline':
      return decline(db, uid, input, wechat)
    case 'rate':
      return rate(db, uid, input)
    case 'complain':
      return complain(db, uid, input)
    case 'tickets':
      return tickets(db, uid)
    case 'appeal':
      return appeal(db, uid, input)
    case 'ratings':
      return ratings(db, uid, input)
    case 'driverStats':
      return driverStats(db, uid)
    case 'contact':
    case 'share':
    case 'shared':
    case 'sos':
    case 'nickname':
    case 'spots':
    case 'help':
    case 'route':
      return extras[input.action](db, uid, input)
    default: {
      if (input.action === 'get') {
        // Read the user, order and contacts from one consistent snapshot. Only
        // an overdue pending order needs a second pass in a write transaction.
        const view = await db.runTransaction((repo) => handle(repo, uid, input), { readOnly: true })
        if (view) return view
      }
      /** @type {{ id: string, status: string, createdAt: number, expiresAt: number, notify?: boolean, redispatched?: boolean }} */
      const response = await dispatchTransaction(db, wechat, async (repo) => {
        const result = await handle(repo, uid, input)
        // A read only reports that the call was handed back; the driver cancel already alerted.
        const handedBack = input.action !== 'get' && result.redispatched
        if ((input.action === 'create' || handedBack) && result.status === 'pending')
          repo.queueDriverAlert(result.id)
        return result
      })
      // The passenger's read keeps the flag so the page can say the call was handed back.
      if (input.action !== 'get') delete response.redispatched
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
exports.businessError = businessError
exports.sweep = sweep
exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  const requestId = context?.request_id || context?.requestId || crypto.randomUUID()
  if (!OPENID && event?.Type === 'Timer' && event.TriggerName === 'expireOrders') {
    const db = (database ||= connect())
    const [maintenance, notifications, assignments, revocations] = await Promise.allSettled([
      sweep(db, cloud),
      retryNotifications(cloud, db),
      sweepAssignments(db, cloud),
      drainBindings(db),
    ])
    const result = {
      revocationFailures: revocations.status === 'fulfilled' ? revocations.value : 1,
      ...(maintenance.status === 'fulfilled' ? maintenance.value : { failed: 1, cleanupFailed: 1 }),
      ...(notifications.status === 'fulfilled' ? notifications.value : { notificationFailures: 1 }),
      ...(assignments.status === 'fulfilled' ? assignments.value : { assignFailures: 1 }),
    }
    const failed =
      result.failed ||
      result.cleanupFailed ||
      result.notificationFailures ||
      result.assignFailures ||
      result.revocationFailures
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
