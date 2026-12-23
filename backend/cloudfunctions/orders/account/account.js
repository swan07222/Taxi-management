const { check } = require('../core/errors')
const { driverFor } = require('./drivers')
const { transact, olderThan, newest } = require('../core/repository')

async function member(db, uid) {
  const user = await db.read('users', uid)
  check(user?.status === 'active', '账号不可用，请联系客服', 'UNAUTHENTICATED')
  return user
}

async function history(db, uid, input) {
  const user = await member(db, uid)
  // Only the authenticated, still-bound driver can see this side of an order.
  const owner =
    input.driver === true ? { driverId: (await driverFor(db, uid, user))._id } : { passengerOpenid: uid }
  const { before, offset = 0 } = input
  // Offset paging is for older clients; the keyset cursor reaches every older row. A deep offset
  // only makes the database walk and discard rows.
  check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000, '分页参数无效', 'INVALID')
  check(before === undefined || offset === 0, '分页参数无效', 'INVALID')
  const query = olderThan(db, owner, before)
  const rows = await db.find('orders', query, {
    fields: ['_id', 'createdAt', 'status', 'pickupAddress', 'destinationAddress', 'fare'],
    sort: newest,
    offset,
    limit: 20,
  })
  if (!rows.length || input.driver === true) return rows
  // Trips the passenger complained about are marked in the list.
  const complaints = await db.find(
    'tickets',
    { kind: 'complaint', fromOpenid: uid, orderId: db.command.in(rows.map((r) => r._id)) },
    { fields: ['orderId'], limit: 20 },
  )
  const complained = new Set(complaints.map((t) => t.orderId))
  return rows.map((r) => (complained.has(r._id) ? { ...r, complained: true } : r))
}

async function feedback(db, uid, input) {
  check(
    typeof input.content === 'string' && input.content.trim().length > 0 && input.content.length <= 300,
    '请输入有效的反馈内容',
    'INVALID',
  )
  await transact(db, async (repo, now) => {
    const user = await member(repo, uid)
    const recent = (user.feedbackTimes || []).filter((time) => time > now - 60000)
    check(recent.length < 5, '提交过于频繁，请稍后再试', 'RATE_LIMITED')
    await repo.update('users', uid, { feedbackTimes: [...recent, now] })
    await repo.insert('feedback', {
      openid: uid,
      content: input.content.trim(),
      createdAt: now,
      handled: false,
    })
  })
  return {}
}

async function nickname(db, uid, input) {
  const value = String(input.nickname || '').trim()
  // Same rule as the account page: full-width digits and separators cannot hide a phone number.
  const digits = value
    .replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-_.·\u3000\uff0d\u2014]/g, '')
  check(value.length <= 20 && !/\d{5,}/.test(digits), '称呼最多 20 个字，不能包含手机号', 'INVALID')
  return transact(db, async (repo) => {
    await member(repo, uid)
    await repo.update('users', uid, { nickname: value })
    return {}
  })
}
const maskPhone = (phone) => (phone ? phone.slice(0, 3) + '****' + phone.slice(-4) : '')

module.exports = { member, history, feedback, nickname, maskPhone }
