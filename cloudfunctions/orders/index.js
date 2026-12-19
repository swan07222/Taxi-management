// @ts-check
const crypto = require('node:crypto')
const cloud = require('wx-server-sdk')
const { repository, transact } = require('./repository')
const { handle, decode, expire } = require('./service')
const { check } = require('./errors')
const { login, bindPhone, apply, deleteAccount } = require('./session')
const { sendCode } = require('./sms')
const { duty, report, nearby } = require('./fleet')
const { reverse, notify } = require('./integrations')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })

// One JSON line per request. Search the CloudBase log by requestId; openids are hashed.
function log(level, entry) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), ...entry })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}
const actor = (uid) => (uid ? crypto.createHash('sha256').update(uid).digest('hex').slice(0, 12) : '')

async function sweep(db) {
  const due = await db
    .collection('orders')
    .where({ status: 'pending', expiresAt: db.command.lte(Date.now()) })
    .field({ _id: true })
    .limit(100)
    .get()
  for (let i = 0; i < due.data.length; i += 10)
    await Promise.all(
      due.data
        .slice(i, i + 10)
        .map(({ _id }) =>
          transact(db, async (tx, now) => expire(tx, decode(await tx.read('orders', _id)), now)),
        ),
    )
  return { checked: due.data.length }
}
async function member(db, uid) {
  const user = await repository(db).read('users', uid)
  check(user?.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  return user
}
async function route(db, uid, input, wechat = cloud, sms = undefined) {
  switch (input.action) {
    case 'login':
      return login(db, uid)
    case 'sendCode':
      return sendCode(db, uid, input.phone, sms)
    case 'bindPhone':
      return bindPhone(db, uid, input)
    case 'apply':
      return apply(db, uid, input)
    case 'deleteAccount':
      return deleteAccount(db, uid)
    case 'duty':
      return duty(db, uid, input)
    case 'report':
      return report(db, uid, input.location)
    case 'nearby':
    case 'availability':
      return nearby(db, uid, input)
    case 'reverse':
      await member(db, uid)
      return reverse(input.location)
    case 'history': {
      await member(db, uid)
      const offset = Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0
      return (
        await db
          .collection('orders')
          .where({ passengerOpenid: uid })
          .field({
            _id: true,
            createdAt: true,
            status: true,
            pickupAddress: true,
            destinationAddress: true,
          })
          .orderBy('createdAt', 'desc')
          .skip(offset)
          .limit(20)
          .get()
      ).data
    }
    case 'feedback': {
      await member(db, uid)
      check(
        typeof input.content === 'string' &&
          input.content.trim().length > 0 &&
          input.content.length <= 300,
        '请输入有效的反馈内容',
        'INVALID',
      )
      await db
        .collection('feedback')
        .add({
          data: { openid: uid, content: input.content.trim(), createdAt: Date.now(), handled: false },
        })
      return {}
    }
    default: {
      /** @type {Record<string, any>} */
      const response = await transact(db, (repo, now) => handle(repo, uid, input, now))
      if (response.notify) {
        delete response.notify
        try {
          await notify(wechat, db, response.id)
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
exports.log = log
exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  const db = cloud.database({ throwOnNotFound: false })
  const requestId = context?.request_id || context?.requestId || crypto.randomUUID()
  if (!OPENID && event.Type === 'Timer' && event.TriggerName === 'expireOrders') {
    const result = await sweep(db)
    log('info', { requestId, event: 'sweep', ...result })
    return result
  }
  const started = Date.now()
  const action = typeof event.action === 'string' ? event.action.slice(0, 20) : ''
  try {
    check(OPENID, '请先登录', 'UNAUTHENTICATED')
    const data = await route(db, OPENID, event)
    log('info', { requestId, action, actor: actor(OPENID), ms: Date.now() - started, ok: true })
    return { ok: true, data, serverTime: Date.now() }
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
      reason: business ? undefined : error?.errCode || error?.name,
    })
    return {
      ok: false,
      code,
      message: business ? error.message : '操作失败，请稍后重试',
      requestId,
    }
  }
}
