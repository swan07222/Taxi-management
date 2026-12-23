// @ts-check
// Passenger ratings, complaints, driver appeals and the driver's own service overview.
const { check } = require('../core/errors')
const { transact } = require('../core/repository')
const { member } = require('../account/account')
const { driverFor } = require('../account/drivers')
const {
  ratingInput,
  stats,
  serviceScore,
  acceptanceRate,
  completionRate,
  averageRating,
  recentCancels,
  scoreRules,
} = require('../shared/quality')
const { bumpDriver, areaOf } = require('../core/scores')
const { options } = require('../core/config')
const { shiftEnded } = require('../booking/trips')

const rateWithin = 7 * 86400000
const complainWithin = 30 * 86400000

async function rate(db, uid, input) {
  return transact(db, async (repo, now) => {
    await member(repo, uid)
    const rating = ratingInput(input, (await options(repo)).ratingTags)
    check(rating, '请选择 1 至 5 星评分', 'INVALID')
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
    if (existing[0]) return { ticketId: existing[0]._id, duplicate: true }
    const areaId = await areaOf(repo, order.areaId, order.driverId)
    const ticketId = await repo.insert('tickets', {
      kind: 'complaint',
      ...(areaId ? { areaId } : {}),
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
    const existing = repo.find
      ? await repo.find('tickets', { kind: 'appeal', parentId: parent._id }, { limit: 1 })
      : []
    if (existing[0]) return { ticketId: existing[0]._id }
    const areaId = parent.areaId || d.areaId
    const ticketId = await repo.insert('tickets', {
      kind: 'appeal',
      ...(areaId ? { areaId } : {}),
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
// Ratings are anonymous: the driver never learns which order or passenger left them, so a row's id
// is its creation time plus its rank among this driver's ratings from the same millisecond
// ("createdAt-rank", in createdAt desc, _id desc order). New ratings are always later, so the id is
// stable and works as a paging cursor without revealing the order id.
function ratingCursor(before) {
  if (before === undefined) return { at: undefined, skip: 0, strict: false }
  // Installed clients send the createdAt of their last row and page strictly older.
  if (typeof before === 'number') return { at: before, skip: 0, strict: true }
  // More than a thousand ratings in one millisecond cannot happen; a larger rank only costs a scan.
  const match = /^(\d{1,16})-(\d{1,3})$/.exec(String(before?.id ?? ''))
  check(match && Number(match[1]) === before.createdAt, '分页参数无效', 'INVALID')
  return { at: before.createdAt, skip: Number(match[2]) + 1, strict: false }
}
async function ratings(db, uid, input) {
  const user = await member(db, uid)
  const d = await driverFor(db, uid, user)
  const { at, skip, strict } = ratingCursor(input.before)
  const query =
    at === undefined
      ? { driverId: d._id }
      : db.command.and([{ driverId: d._id }, { createdAt: (strict ? db.command.lt : db.command.lte)(at) }])
  // With a compound cursor the rows from the cursor's millisecond come first; skip those already shown.
  const rows = await db.find('ratings', query, {
    fields: ['_id', 'stars', 'tags', 'comment', 'createdAt'],
    sort: [
      ['createdAt', 'desc'],
      ['_id', 'desc'],
    ],
    offset: skip,
    limit: 20,
  })
  let rank = 0
  return rows.map((row, i) => {
    if (i === 0 || row.createdAt !== rows[i - 1].createdAt) rank = row.createdAt === at && !strict ? skip : 0
    else rank++
    return {
      id: row.createdAt + '-' + rank,
      stars: row.stars,
      tags: row.tags || [],
      comment: row.comment || '',
      createdAt: row.createdAt,
    }
  })
}
async function driverStats(db, uid) {
  const user = await member(db, uid)
  const d = await driverFor(db, uid, user)
  const now = Date.now()
  const s = stats(d.stats)
  const live = d.online && d.onlineSince ? await db.read('driverPresence', d._id) : null
  const onShift = !!live && !shiftEnded(d, live, now)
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
    onlineMinutes: onShift ? Math.floor((now - d.onlineSince) / 60000) : 0,
    rules: scoreRules,
  }
}
module.exports = { rate, complain, tickets, appeal, ratings, driverStats }
