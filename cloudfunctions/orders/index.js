const cloud = require('wx-server-sdk')
const { repository, transact } = require('./repository')
const { handle, check, decode, expire } = require('./service')
const { login } = require('./session')
const { duty, report, nearby } = require('./fleet')
const { reverse, notify } = require('./integrations')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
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
async function route(db, uid, input, wechat = cloud) {
  switch (input.action) {
    case 'login':
      return login(db, wechat, uid, input)
    case 'duty':
      return duty(db, uid, input)
    case 'report':
      return report(db, uid, input.location)
    case 'nearby':
    case 'availability':
      return nearby(db, uid, input)
    case 'history':
    case 'feedback':
    case 'reverse': {
      const user = await repository(db).read('users', uid)
      check(user?.status === 'active')
      if (input.action === 'reverse') return reverse(input.location)
      if (input.action === 'history') {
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
      check(
        typeof input.content === 'string' && input.content.trim().length && input.content.length <= 300,
        '请输入有效的反馈内容',
      )
      await db
        .collection('feedback')
        .add({
          data: { openid: uid, content: input.content.trim(), createdAt: Date.now(), handled: false },
        })
      return {}
    }
    default: {
      const response = await transact(db, (repo, now) => handle(repo, uid, input, now))
      if (response.notify) {
        delete response.notify
        try {
          await notify(wechat, db, response.id)
        } catch {
          console.warn('Acceptance notification failed', response.id)
        }
      }
      return response
    }
  }
}
exports.route = route
exports.sweep = sweep
exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const db = cloud.database({ throwOnNotFound: false })
  if (!OPENID && event.Type === 'Timer' && event.TriggerName === 'expireOrders') return sweep(db)
  try {
    check(OPENID, '请先登录')
    const data = await route(db, OPENID, event)
    return { ok: true, data, serverTime: Date.now() }
  } catch (error) {
    if (!error.business) console.error('Request failed', error.errCode || error.name)
    return { ok: false, message: error.business ? error.message : '操作失败，请稍后重试' }
  }
}
