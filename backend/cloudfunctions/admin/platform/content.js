// @ts-check
// Announcements and the 动态 feed.
const { byIds } = require('../shared/records.cjs')
const { requireValue, value } = require('../core/policy')
const { inScope, scoped, limited, requireUnlimited } = require('../core/operations')
const { pageOf } = require('../core/pagination')

// Announcements target passengers, drivers or both, optionally one area. The newest active one
// that matches is shown in the Mini Program; older ones stay as history.
const announcements = (db, { offset = 0, before = undefined }) =>
  pageOf(db, 'announcements', {}, { offset, before })
// A role limited to some areas posts and withdraws announcements of those areas only.
async function saveAnnouncement(tx, input, admin, role) {
  if (input.id) {
    const id = value(input.id, 100)
    const row = await tx.read('announcements', id)
    requireValue(row && !row.retired, '公告不存在或已归档')
    inScope(role, row.areaId)
    requireValue(typeof input.active === 'boolean')
    requireValue(
      !input.active || !row.expiresAt || row.expiresAt > Date.now(),
      '公告已过截止时间，请重新发布新公告',
    )
    await tx.update('announcements', id, { active: input.active })
    return (input.active ? '重新发布：' : '撤下：') + row.title
  }
  const title = value(input.title, 30)
  const content = value(input.content, 500)
  requireValue(['all', 'passenger', 'driver'].includes(input.audience), '请选择公告对象')
  const areaId = input.areaId ? value(input.areaId, 100) : ''
  inScope(role, areaId)
  if (areaId) requireValue(await tx.read('areas', areaId), '区域不存在')
  const expiresAt = input.expiresAt ?? null
  requireValue(
    expiresAt === null || (Number.isSafeInteger(expiresAt) && expiresAt > Date.now()),
    '截止时间须晚于现在',
  )
  await tx.insert('announcements', {
    title,
    content,
    audience: input.audience,
    areaId,
    active: true,
    adminId: admin._id,
    createdAt: Date.now(),
    expiresAt,
  })
  return '发布公告：' + title
}

// 动态: staff post straight to the feed. A driver's post waits here until staff approve or refuse it.
const feedStates = ['pending', 'published', 'rejected', 'withdrawn']
// The feed has no areas: everyone reads every post. A role limited to some areas moderates only the
// posts of its own drivers.
/** @param {any} db @param {any} role @param {Record<string, any>} query */
async function feedQuery(db, role, query) {
  if (!role || !limited(role)) return query
  const drivers = await db.find('drivers', scoped(db, role, {}, 'drivers'), { fields: ['_id'], limit: null })
  return { ...query, driverId: db.command.in(drivers.map((d) => d._id)) }
}
/**
 * @param {any} db @param {{ offset?: number, before?: any, filter?: { status?: string } }} input
 * @param {any} [role]
 */
async function feedPosts(db, { offset = 0, before = undefined, filter = {} }, role) {
  requireValue(filter && typeof filter === 'object')
  const status = filter.status || 'pending'
  requireValue(feedStates.includes(status), '状态无效')
  const page = await pageOf(db, 'feedPosts', await feedQuery(db, role, { status }), { offset, before })
  const drivers = await byIds(
    db,
    'drivers',
    page.items.map((r) => r.driverId),
    ['_id', 'name', 'plate'],
  )
  const authorOf = ({ driverId }) => {
    if (!driverId) return '平台'
    const d = drivers.get(driverId)
    return d ? d.name + (d.plate ? '（' + d.plate + '）' : '') : '司机'
  }
  return {
    ...page,
    items: page.items.map((r) => ({ ...r, author: authorOf(r) })),
  }
}
async function saveFeedPost(tx, input, admin, role) {
  if (!input.id) {
    requireUnlimited(role)
    const text = value(input.content, 500)
    await tx.insert('feedPosts', {
      kind: 'staff',
      adminId: admin._id,
      content: text,
      status: 'published',
      reason: '',
      createdAt: Date.now(),
    })
    return '发布动态：' + text.slice(0, 20)
  }
  const row = await tx.read('feedPosts', value(input.id, 100))
  requireValue(row, '动态不存在')
  if (role && limited(role)) {
    if (!row.driverId) requireUnlimited(role)
    inScope(role, (await tx.read('drivers', row.driverId))?.areaId)
  }
  const review = { reviewerId: admin._id, reviewedAt: Date.now() }
  if (input.decision === 'approve') {
    requireValue(row.status === 'pending', '这条动态已处理')
    await tx.update('feedPosts', row._id, { ...review, status: 'published', reason: '' })
    return '通过动态：' + row.content.slice(0, 20)
  }
  if (input.decision === 'reject') {
    requireValue(row.status === 'pending', '这条动态已处理')
    const reason = value(input.reason, 100)
    await tx.update('feedPosts', row._id, { ...review, status: 'rejected', reason })
    return '拒绝动态：' + row.content.slice(0, 20)
  }
  requireValue(input.decision === 'remove', '操作无效')
  requireValue(row.status === 'published', '只能撤下已展示的动态')
  await tx.update('feedPosts', row._id, { ...review, status: 'withdrawn' })
  return '撤下动态：' + row.content.slice(0, 20)
}
module.exports = { announcements, saveAnnouncement, feedPosts, feedQuery, saveFeedPost }
