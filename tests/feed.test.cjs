// 动态: staff post directly, a driver's post is shown to others only after approval.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { feed, myPosts, postFeed, withdrawPost } = require('../backend/cloudfunctions/orders/community/feed')
const content = require('../backend/cloudfunctions/admin/platform/content')

const read = (path) => fs.readFileSync(path, 'utf8')

function fixture() {
  const data = {
    users: {
      p1: { status: 'active', role: 'passenger' },
      u1: { status: 'active', role: 'driver', driverId: 'd1', phone: '13800000000' },
    },
    drivers: {
      d1: { name: '王建国', plate: '吉H12345', status: 'active', boundOpenid: 'u1', phone: '13800000000' },
    },
    feedPosts: {
      s1: { kind: 'staff', content: '平台通知', status: 'published', createdAt: 30 },
      a1: { kind: 'driver', driverId: 'd1', content: '已通过', status: 'published', createdAt: 20 },
      a2: { kind: 'driver', driverId: 'd1', content: '等待审核', status: 'pending', createdAt: 10 },
    },
  }
  let n = 0
  const command = {
    lt: (v) => ({ lt: v }),
    in: (v) => ({ in: v }),
    before:
      ({ createdAt, id }) =>
      (row) =>
        row.createdAt < createdAt || (row.createdAt === createdAt && row._id < id),
    or: (list) => ({ or: list }),
    and: (list) => ({ and: list }),
  }
  const match = (row, q) =>
    typeof q === 'function'
      ? q(row)
      : q.or
        ? q.or.some((x) => match(row, x))
        : q.and
          ? q.and.every((x) => match(row, x))
          : Object.entries(q).every(([k, v]) =>
              v?.in ? v.in.includes(row[k]) : v?.lt !== undefined ? row[k] < v.lt : row[k] === v,
            )
  const repo = {
    command,
    read: async (t, id) => (data[t][id] ? { _id: id, ...structuredClone(data[t][id]) } : undefined),
    find: async (t, q, o = {}) => {
      const rows = Object.entries(data[t])
        .map(([_id, r]) => ({ _id, ...r }))
        .filter((r) => match(r, q))
        .sort((a, b) => b.createdAt - a.createdAt || (a._id < b._id ? 1 : -1))
      return structuredClone(rows.slice(0, o.limit ?? rows.length))
    },
    insert: async (t, row) => {
      const id = 'n' + ++n
      data[t][id] = { ...row }
      return id
    },
    update: async (t, id, patch) => Object.assign(data[t][id], patch),
  }
  return { data, db: { ...repo, runTransaction: (fn) => fn(repo) } }
}

test('everyone sees staff posts and approved driver posts, but not pending ones', async () => {
  const { db } = fixture()
  const { items, more } = await feed(db, 'p1', {})
  assert.deepEqual(
    items.map((i) => [i.id, i.author, i.staff]),
    [
      ['s1', '平台', true],
      ['a1', '王师傅', false],
    ],
  )
  assert.equal(more, false)
  // A driver appears by surname only.
  assert.ok(!JSON.stringify(items).includes('吉H12345'))
  const page = await feed(db, 'p1', { before: { createdAt: 30, id: 's1' } })
  assert.deepEqual(
    page.items.map((i) => i.id),
    ['a1'],
  )
})

test('a driver submits a post that waits for review, within limits', async () => {
  const { db, data } = fixture()
  await assert.rejects(postFeed(db, 'p1', { content: 'hi' }), { business: true })
  await assert.rejects(postFeed(db, 'u1', { content: '   ' }), { business: true })
  await assert.rejects(postFeed(db, 'u1', { content: 'x'.repeat(501) }), { business: true })
  await postFeed(db, 'u1', { content: '路况提醒' })
  const created = Object.values(data.feedPosts).find((r) => r.content === '路况提醒')
  assert.equal(created.status, 'pending')
  assert.equal(created.kind, 'driver')
  // The new post is not public until staff approve it.
  assert.ok(!(await feed(db, 'p1', {})).items.some((i) => i.content === '路况提醒'))
  // Three waiting posts is the cap.
  await postFeed(db, 'u1', { content: '第三条' })
  await assert.rejects(postFeed(db, 'u1', { content: '第四条' }), { business: true })
})

test('a driver sees review state and can withdraw only their own posts', async () => {
  const { db, data } = fixture()
  data.feedPosts.a2.status = 'rejected'
  data.feedPosts.a2.reason = '内容不合适'
  const mine = await myPosts(db, 'u1')
  assert.deepEqual(
    mine.map((p) => [p.id, p.status, p.reason]),
    [
      ['a1', 'published', ''],
      ['a2', 'rejected', '内容不合适'],
    ],
  )
  await withdrawPost(db, 'u1', { id: 'a1' })
  assert.equal(data.feedPosts.a1.status, 'withdrawn')
  await assert.rejects(withdrawPost(db, 'u1', { id: 's1' }), { business: true })
  await assert.rejects(myPosts(db, 'p1'), { business: true })
})

test('staff approve, refuse with a reason, publish directly and take down', async () => {
  const { db, data } = fixture()
  const tx = db
  const admin = { _id: 'admin1' }
  await content.saveFeedPost(tx, { content: '节日通知' }, admin)
  const staffPost = Object.values(data.feedPosts).find((r) => r.content === '节日通知')
  assert.equal(staffPost.status, 'published')
  assert.equal(staffPost.kind, 'staff')
  await content.saveFeedPost(tx, { id: 'a2', decision: 'approve' }, admin)
  assert.equal(data.feedPosts.a2.status, 'published')
  assert.equal(data.feedPosts.a2.reviewerId, 'admin1')
  // Already handled.
  await assert.rejects(content.saveFeedPost(tx, { id: 'a2', decision: 'approve' }, admin))
  data.feedPosts.a2.status = 'pending'
  await assert.rejects(content.saveFeedPost(tx, { id: 'a2', decision: 'reject' }, admin))
  await content.saveFeedPost(tx, { id: 'a2', decision: 'reject', reason: '广告' }, admin)
  assert.equal(data.feedPosts.a2.reason, '广告')
  await content.saveFeedPost(tx, { id: 's1', decision: 'remove' }, admin)
  assert.equal(data.feedPosts.s1.status, 'withdrawn')
})

test('the passenger tab is 动态, 客服 stays under 我的, and the feed is wired end to end', () => {
  const dock = read('frontend/miniprogram/components/tab-dock/index.wxml')
  assert.match(dock, /\{\{driver\?'服务分':'动态'\}\}/)
  assert.doesNotMatch(dock, /'客服'/)
  assert.match(read('frontend/miniprogram/components/tab-dock/index.ts'), /\/pages\/feed\/index/)
  assert.match(read('frontend/miniprogram/app.json'), /pages\/feed\/index/)
  // 客服与投诉 is still reachable from 我的.
  assert.match(read('frontend/miniprogram/pages/account/index.wxml'), /bindtap="service"[^>]*>.*客服与投诉/)
  // Only drivers get the composer; staff review lives in the console.
  const page = read('frontend/miniprogram/pages/feed/index.wxml')
  assert.match(page, /<block wx:if="\{\{driver\}\}">[\s\S]*group surface compose/)
  assert.match(read('frontend/miniprogram/pages/center/index.ts'), /feed\/index\?driver=1/)
  const sectionOf = read('backend/cloudfunctions/admin/core/operations.js')
  assert.match(sectionOf, /feedPosts: 'announcements'/)
  assert.match(sectionOf, /saveFeedPost: 'announcements'/)
  const migration = read('backend/database/024_feed_posts.sql')
  assert.match(migration, /CREATE TABLE "feedPosts"/)
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE ON "feedPosts" TO jdl_orders/)
  assert.match(read('deployment/README.md'), /024_feed_posts\.sql/)
})

test('the demo feed shows a staff post and keeps a driver post pending', async () => {
  const storage = new Map()
  global.wx = {
    getStorageSync: (k) => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: (k) => storage.delete(k),
  }
  const demo = require('../.test-build/services/demo')
  const { local } = require('../.test-build/services/local')
  demo.reset()
  assert.ok((await local.request('feed', {})).items.some((i) => i.staff))
  await local.request('postFeed', { content: '演示动态' })
  const [post] = await local.request('myPosts', {})
  assert.equal(post.status, 'pending')
  assert.ok(!(await local.request('feed', {})).items.some((i) => i.content === '演示动态'))
  await local.request('withdrawPost', { id: post.id })
  assert.equal((await local.request('myPosts', {}))[0].status, 'withdrawn')
})

test('the red dot shows for a post this phone has not seen, and clears once read', async (t) => {
  const storage = new Map()
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
  }
  const api = require('../.test-build/services/api')
  t.mock.method(api, 'request', async () => ({ items: [{ createdAt: 500 }], more: false }))
  const { hasUnread, markSeen } = require('../.test-build/services/feed-seen')
  assert.equal(await hasUnread(100000), true)
  markSeen(500)
  assert.equal(await hasUnread(100001), false)
})

test('every migration after 008 names the jdl schema for its tables', () => {
  for (const file of fs
    .readdirSync('backend/database')
    .filter((name) => /^\d{3}_/.test(name) && name > '009')) {
    const sql = read('backend/database/' + file).replace(/--.*$/gm, '')
    const bare = /(?:CREATE TABLE|ALTER TABLE|REFERENCES) (?:IF NOT EXISTS )?(?!jdl\.)["a-z]/.test(sql)
    assert.ok(!bare || /search_path\s*=\s*jdl/.test(sql), file)
  }
})

test('the account is locked before its posts are counted, so parallel posts keep the limit', async () => {
  const { db, data } = fixture()
  const run = db.runTransaction
  let inside = false
  let queue = Promise.resolve()
  db.runTransaction = (fn) => {
    const next = queue.then(() =>
      run(async (repo) => {
        inside = true
        try {
          return await fn(repo)
        } finally {
          inside = false
        }
      }),
    )
    queue = next.catch(() => {})
    return next
  }
  const read = db.read
  db.read = async (...args) => {
    assert.ok(inside, 'the account must be read inside the transaction')
    return read(...args)
  }
  const sent = await Promise.allSettled(
    ['一', '二', '三', '四'].map((c) => postFeed(db, 'u1', { content: c })),
  )
  assert.equal(sent.filter((r) => r.status === 'fulfilled').length, 2)
  assert.equal(Object.values(data.feedPosts).filter((r) => r.status === 'pending').length, 3)
})

test('an older page that arrives after a refresh does not bring back the old list', async (t) => {
  const api = require('../.test-build/services/api')
  let definition
  global.Page = (def) => (definition = def)
  global.wx = { getStorageSync: () => '', setStorageSync: () => {}, showToast: () => {} }
  const file = require.resolve('../.test-build/pages/feed/index')
  delete require.cache[file]
  const older = Promise.withResolvers()
  let first = 'old'
  t.mock.method(api, 'request', async (action, input) => {
    if (input.before) return older.promise
    return { items: [{ id: first, author: '平台', content: first, createdAt: 5 }], more: true }
  })
  require(file)
  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(v) {
      Object.assign(this.data, v)
    },
  }
  await page.load()
  const more = page.loadMore()
  first = 'new'
  await page.load()
  older.resolve({ items: [{ id: 'older', author: '平台', content: '', createdAt: 1 }], more: false })
  await more
  assert.deepEqual(
    page.data.items.map((r) => r.id),
    ['new'],
  )
  assert.equal(page.data.loadingMore, false)
})
