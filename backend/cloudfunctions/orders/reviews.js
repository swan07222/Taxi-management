// @ts-check
// Passenger ratings, complaints, driver appeals and the driver's own service overview.
const { check } = require('./errors')
const { transact } = require('./repository')
const { member } = require('./account')
const { driverFor } = require('./drivers')
const {
  ratingInput,
  stats,
  serviceScore,
  acceptanceRate,
  completionRate,
  averageRating,
  recentCancels,
  scoreRules,
} = require('./quality')
const { bumpDriver } = require('./scores')
const { options } = require('./config')

const rateWithin = 7 * 86400000
const complainWithin = 30 * 86400000

async function rate(db, uid, input) {
  const rating = ratingInput(input)
  check(rating, '请选择 1 至 5 星评分', 'INVALID')
  return transact(db, async (repo, now) => {
    await member(repo, uid)
    const order = await repo.read('orders', input.id)
    check(order?.passengerOpenid === uid, '订单不存在', 'INVALID')
    check(order.status === 'completed' && order.driverId, '行程结束后才能评价', 'STATE_CHANGED')
    if (order.rated) return {}
    check(now - order.completedAt <= rateWithin, '已超过评价时间', 'STATE_CHANGED')
    await repo.set('ratings', order._id, {
      driverId: order.driverId,
      passengerOpenid: uid,
      ...rating,
      createdAt: now,
    })
    await repo.update('orders', order._id, { rated: true })
    await bumpDriver(
      repo,
      order.driverId,
      (s) => {
        s.ratingSum += rating.stars
        s.ratingCount++
      },
      now,
    )
    return {}
  })
}
function history(note, at, by = 'user') {
  return [{ at, by, action: 'create', note }]
}
async function complain(db, uid, input) {
  const content = typeof input.content === 'string' ? input.content.trim() : ''
  check(content.length >= 2 && content.length <= 500, '请填写投诉内容', 'INVALID')
  return transact(db, async (repo, now) => {
    await member(repo, uid)
    const { complaintCategories } = await options(repo)
    check(complaintCategories.includes(input.category), '请选择投诉类型', 'INVALID')
    const order = await repo.read('orders', input.id)
    check(order && order.driverId, '订单不存在', 'INVALID')
    const passenger = order.passengerOpenid === uid
    const user = await repo.read('users', uid)
    const driver = !passenger && user?.driverId === order.driverId
    check(passenger || driver, '订单不存在', 'INVALID')
    check(now - order.createdAt <= complainWithin, '已超过投诉时间', 'STATE_CHANGED')
    const existing = repo.find
      ? await repo.find('tickets', { orderId: order._id, fromOpenid: uid, kind: 'complaint' }, { limit: 1 })
      : []
    if (existing[0]) return { ticketId: existing[0]._id }
    const ticketId = await repo.insert('tickets', {
      kind: 'complaint',
      orderId: order._id,
      fromRole: passenger ? 'passenger' : 'driver',
      fromOpenid: uid,
      driverId: order.driverId,
      passengerOpenid: order.passengerOpenid || '',
      category: input.category,
      content,
      status: 'open',
      compensation: 0,
      deduction: 0,
      history: history(input.category, now),
      createdAt: now,
    })
    return { ticketId }
  })
}
function ticketView(row, mine, canAppeal) {
  return {
    id: row._id,
    kind: row.kind,
    orderId: row.orderId || '',
    category: row.category,
    // A driver sees the category and the outcome of a complaint, not the passenger's words.
    content: mine ? row.content : '',
    status: row.status,
    fault: row.fault || undefined,
    resolution: row.resolution || '',
    deduction: row.deduction || 0,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt || undefined,
    canAppeal,
    mine,
  }
}
async function tickets(db, uid) {
  const user = await member(db, uid)
  const sort = [
    ['createdAt', 'desc'],
    ['_id', 'desc'],
  ]
  const own = await db.find('tickets', { fromOpenid: uid }, { sort, limit: 30 })
  const result = own.map((row) => ticketView(row, true, false))
  if (user.role === 'driver' && user.driverId) {
    // Complaints about this driver that staff have looked at, and whether an appeal is still open.
    const about = await db.find(
      'tickets',
      db.command.and([
        { driverId: user.driverId, kind: 'complaint', fromRole: 'passenger' },
        { status: db.command.in(['resolved', 'closed']) },
      ]),
      { sort, limit: 30 },
    )
    const appealed = new Set(own.filter((t) => t.kind === 'appeal').map((t) => t.parentId))
    for (const row of about)
      result.push(
        ticketView(row, false, row.fault === 'driver' && row.status === 'resolved' && !appealed.has(row._id)),
      )
  }
  return result.sort((a, b) => b.createdAt - a.createdAt)
}
async function appeal(db, uid, input) {
  const content = typeof input.content === 'string' ? input.content.trim() : ''
  check(content.length >= 2 && content.length <= 500, '请填写申诉理由', 'INVALID')
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    const d = await driverFor(repo, uid, user)
    const parent = await repo.read('tickets', input.ticketId)
    check(parent?.driverId === d._id && parent.kind === 'complaint', '投诉记录不存在', 'INVALID')
    check(parent.status === 'resolved' && parent.fault === 'driver', '该投诉无需申诉', 'STATE_CHANGED')
    const existing = repo.find ? await repo.find('tickets', { parentId: parent._id }, { limit: 1 }) : []
    if (existing[0]) return { ticketId: existing[0]._id }
    const ticketId = await repo.insert('tickets', {
      kind: 'appeal',
      orderId: parent.orderId || '',
      fromRole: 'driver',
      fromOpenid: uid,
      driverId: d._id,
      passengerOpenid: parent.passengerOpenid || '',
      category: parent.category,
      content,
      status: 'open',
      parentId: parent._id,
      compensation: 0,
      deduction: 0,
      history: history('申诉', now),
      createdAt: now,
    })
    return { ticketId }
  })
}
async function ratings(db, uid, input) {
  const user = await member(db, uid)
  const d = await driverFor(db, uid, user)
  const query =
    input.before === undefined
      ? { driverId: d._id }
      : db.command.and([{ driverId: d._id }, { createdAt: db.command.lt(input.before) }])
  const rows = await db.find('ratings', query, {
    fields: ['_id', 'stars', 'tags', 'comment', 'createdAt'],
    sort: [
      ['createdAt', 'desc'],
      ['_id', 'desc'],
    ],
    limit: 20,
  })
  // Ratings are anonymous: the driver never learns which order or passenger left them.
  return rows.map((row, i) => ({
    id: String(row.createdAt) + '-' + i,
    stars: row.stars,
    tags: row.tags || [],
    comment: row.comment || '',
    createdAt: row.createdAt,
  }))
}
async function driverStats(db, uid) {
  const user = await member(db, uid)
  const d = await driverFor(db, uid, user)
  const now = Date.now()
  const s = stats(d.stats)
  const pct = (v) => Math.round(v * 1000) / 10
  return {
    score: serviceScore(s, now),
    accepted: s.accepted,
    completed: s.completed,
    completionRate: pct(completionRate(s)),
    acceptanceRate: pct(acceptanceRate(s)),
    rating: s.ratingCount ? Math.round(averageRating(s) * 10) / 10 : 0,
    ratingCount: s.ratingCount,
    cancels: recentCancels(s, now),
    onlineMinutes: d.online && d.onlineSince ? Math.floor((now - d.onlineSince) / 60000) : 0,
    rules: scoreRules,
  }
}
module.exports = { rate, complain, tickets, appeal, ratings, driverStats }
