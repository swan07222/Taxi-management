// Filters: plain objects compare for equality, `command` builds everything else.
const { column, encode } = require('./schema.cjs')

const compare = (op) => (value) => (key, bind) => column(key) + ' ' + op + ' ' + bind(value)
const combine = (op) => (queries) => (bind) =>
  '(' + queries.map((q) => where(q, bind)).join(' ' + op + ' ') + ')'
const command = {
  lt: compare('<'),
  lte: compare('<='),
  gte: compare('>='),
  gt: compare('>'),
  and: combine('AND'),
  or: combine('OR'),
  range: (lo, hi) => (key, bind) =>
    column(key) + ' >= ' + bind(lo) + ' AND ' + column(key) + ' < ' + bind(hi),
  in: (values) => (key, bind) => column(key) + ' = ANY(' + bind(values) + '::text[])',
  // Case-insensitive substring match. LIKE wildcards in the input are matched literally.
  contains: (text) => (key, bind) =>
    column(key) + " ILIKE '%' || " + bind(String(text).replace(/[\\%_]/g, (c) => '\\' + c)) + " || '%'",
  // Rows after a cursor in a newest-first list. A row comparison lets the index start at the cursor;
  // the equivalent OR walks every newer row first.
  before:
    ({ createdAt, id }) =>
    (bind) =>
      '("createdAt",_id) < (' + bind(createdAt) + '::bigint,' + bind(id) + '::text)',
  within:
    ({ west, south, east, north }) =>
    (key, bind) =>
      column(key) +
      ' <@ box(point(' +
      bind(west) +
      ',' +
      bind(south) +
      '),point(' +
      bind(east) +
      ',' +
      bind(north) +
      '))',
}
function where(query, bind) {
  if (typeof query === 'function') return query(bind)
  return (
    Object.entries(query)
      .map(([key, val]) => {
        if (typeof val === 'function') return val(key, bind)
        const v = encode(key, val)
        return column(key) + (v === null ? ' IS NULL' : ' = ' + bind(v))
      })
      .join(' AND ') || 'TRUE'
  )
}
module.exports = { command, where }
