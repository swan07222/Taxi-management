// @ts-check
const { check } = require('./errors')

// Each callback runs on one PostgreSQL connection. External calls belong after commit.
function transact(db, fn) {
  return db.runTransaction((tx) => fn(tx, Date.now()))
}
const newest = [
  ['createdAt', 'desc'],
  ['_id', 'desc'],
]
/**
 * Rows of a newest-first list after the last one the client has; the id breaks equal times.
 * @param {any} db @param {Record<string, unknown>} query @param {{ id: string, createdAt: number }} [before]
 */
function olderThan(db, query, before) {
  if (before === undefined) return query
  check(
    Number.isSafeInteger(before?.createdAt) &&
      typeof before.id === 'string' &&
      before.id.length > 0 &&
      before.id.length <= 100,
    '分页参数无效',
    'INVALID',
  )
  const c = db.command
  return c.or([
    { ...query, createdAt: c.lt(before.createdAt) },
    { ...query, createdAt: before.createdAt, _id: c.lt(before.id) },
  ])
}
module.exports = { transact, newest, olderThan }
