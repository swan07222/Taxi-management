const { requireValue, value } = require('./policy')

// Page through equal timestamps in a stable order. Keep offsets for older callers.
function olderRows(db, query, before, offset) {
  if (before === undefined) return query
  requireValue(offset === 0 && Number.isSafeInteger(before?.createdAt), '分页参数无效')
  const id = value(before.id, 100)
  const c = db.command
  const boundary = c.or([
    { createdAt: c.lt(before.createdAt) },
    { createdAt: before.createdAt, _id: c.lt(id) },
  ])
  return typeof query === 'function' || Object.keys(query).length ? c.and([query, boundary]) : boundary
}

const pageSize = 20
const newest = [
  ['createdAt', 'desc'],
  ['_id', 'desc'],
]

/** @param {{offset: number, before?: {id: string, createdAt: number}, fields?: string[]}} options */
async function pageOf(db, table, query, options) {
  const { offset, before, fields } = options
  requireValue(Number.isSafeInteger(offset) && offset >= 0)
  const items = await db.find(table, olderRows(db, query, before, offset), {
    sort: newest,
    limit: pageSize,
    offset,
    fields,
  })
  return { items, more: items.length === pageSize }
}
module.exports = { olderRows, pageOf, pageSize, newest }
