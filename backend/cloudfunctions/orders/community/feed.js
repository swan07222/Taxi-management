// @ts-check
// 动态: a feed everyone signed in can read. Staff post to it directly. A driver's post stays
// pending until staff approve it in the console; only then does anyone else see it.
const { byIds } = require('../shared/records.cjs')
const { check } = require('../core/errors')
const { transact, olderThan, newest } = require('../core/repository')
const { member } = require('../account/account')
const { driverFor } = require('../account/drivers')

const pageSize = 20
const maxContent = 500
const maxPending = 3
const maxPerDay = 10

const shown = (row, author) => ({
  id: row._id,
  author,
  staff: row.kind === 'staff',
  content: row.content,
  createdAt: row.createdAt,
})
// Drivers appear by surname only, never with a plate or phone number.
const driverLabel = (driver) => (driver?.name ? String(driver.name).slice(0, 1) + '师傅' : '司机')

// Published posts, newest first, paged by a keyset cursor like the trip list.
/** @param {any} db @param {string} uid @param {{ before?: { id: string, createdAt: number } }} [input] */
async function feed(db, uid, { before } = {}) {
  await member(db, uid)
  const query = olderThan(db, { status: 'published' }, before)
  const rows = await db.find('feedPosts', query, {
    sort: newest,
    limit: pageSize,
  })
  const drivers = await byIds(
    db,
    'drivers',
    rows.map((r) => r.driverId),
    ['_id', 'name'],
  )
  return {
    items: rows.map((r) => shown(r, r.kind === 'staff' ? '平台' : driverLabel(drivers.get(r.driverId)))),
    more: rows.length === pageSize,
  }
}

// The driver's own posts with their review state, so a rejection and its reason can be read.
async function myPosts(db, uid) {
  const user = await member(db, uid)
  const driver = await driverFor(db, uid, user)
  const rows = await db.find(
    'feedPosts',
    { driverId: driver._id },
    {
      sort: newest,
      limit: pageSize,
    },
  )
  return rows.map((r) => ({ ...shown(r, '我'), status: r.status, reason: r.reason || '' }))
}

async function postFeed(db, uid, { content }) {
  const text = typeof content === 'string' ? content.trim() : ''
  check(text.length > 0 && text.length <= maxContent, '请输入 1 至 500 字的内容', 'INVALID')
  await transact(db, async (repo, now) => {
    // Locks the account, so posts sent at the same moment are counted one after another.
    const user = await member(repo, uid)
    const driver = await driverFor(repo, uid, user)
    const mine = await repo.find(
      'feedPosts',
      { driverId: driver._id },
      { fields: ['status', 'createdAt'], sort: [['createdAt', 'desc']], limit: maxPerDay },
    )
    check(
      mine.filter((r) => r.status === 'pending').length < maxPending,
      '还有未审核的内容，请等待审核后再发布',
      'INVALID',
    )
    check(
      mine.filter((r) => now - r.createdAt < 24 * 3600000).length < maxPerDay,
      '今天发布得太多了，请明天再试',
      'INVALID',
    )
    await repo.insert('feedPosts', {
      kind: 'driver',
      driverId: driver._id,
      content: text,
      status: 'pending',
      reason: '',
      createdAt: now,
    })
  })
  return { submitted: true }
}

// A driver can take back a post that is waiting or already shown.
async function withdrawPost(db, uid, { id }) {
  const user = await member(db, uid)
  const driver = await driverFor(db, uid, user)
  await transact(db, async (repo) => {
    const row = await repo.read('feedPosts', id)
    check(row?.driverId === driver._id, '只能撤回自己的内容', 'FORBIDDEN')
    if (row.status === 'pending' || row.status === 'published')
      await repo.update('feedPosts', id, { status: 'withdrawn' })
  })
  return { withdrawn: true }
}

module.exports = { feed, myPosts, postFeed, withdrawPost }
