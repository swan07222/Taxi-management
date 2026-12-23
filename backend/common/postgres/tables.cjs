// Reads and writes of single rows and simple filters, whatever the table.
const { randomUUID } = require('node:crypto')
const { column, table, encode, decode, unlocked } = require('./schema.cjs')
const { where } = require('./query.cjs')

// Replacing a row clears the prior SMS challenge or deleted account fields too.
const reset = {
  smsCodes: ['phone', 'hash', 'challenge', 'tries', 'expiresAt'],
  users: [
    'phone',
    'driverId',
    'applicationId',
    'activeOrderId',
    'sharedPhone',
    'calls',
    'cancels',
    'requests',
    'feedbackTimes',
    'lastRequestId',
    'lastOrderId',
    'termsVersion',
    'acceptedAt',
    'blocked',
    'token',
  ],
  drivers: ['reason', 'submittedAt', 'reviewedAt', 'activeOrderId'],
}
function insertion(name, id, fields) {
  const keys = Object.keys(fields)
  const values = [id, ...keys.map((k) => encode(k, fields[k]))]
  const sql =
    'INSERT INTO ' +
    table(name) +
    ' (_id,' +
    keys.map(column).join(',') +
    ') VALUES (' +
    values.map((_, i) => '$' + (i + 1)).join(',') +
    ')'
  return { keys, values, sql }
}

// `locked` reads take the row (or its key) FOR UPDATE until the transaction ends.
module.exports = function tables(run, locked) {
  async function find(name, filter, options = {}) {
    const params = [],
      bind = (v) => '$' + params.push(v)
    const fields = options.count ? 'count(*)::int AS total' : options.fields?.map(column).join(',') || '*'
    let sql = 'SELECT ' + fields + ' FROM ' + table(name) + ' WHERE ' + where(filter, bind)
    if (options.sort)
      sql +=
        ' ORDER BY ' +
        options.sort.map(([k, dir]) => column(k) + (dir === 'desc' ? ' DESC' : ' ASC')).join(',')
    if (!options.count && options.limit !== null)
      sql += ' LIMIT ' + bind(options.limit ?? 20) + ' OFFSET ' + bind(options.offset ?? 0)
    return (await run(sql, params)).rows.map(decode)
  }
  return {
    find,
    point: (p) => ({ longitude: p.longitude, latitude: p.latitude }),
    count: async (name, filter) => (await find(name, filter, { count: true }))[0].total,
    // Serialises writers of one logical record that has no lockable row (an area, for example).
    async advisory(key) {
      await run('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key])
    },
    async read(name, id) {
      const lock = locked && !unlocked.has(name)
      const sql = 'SELECT * FROM ' + table(name) + ' WHERE _id=$1' + (lock ? ' FOR UPDATE' : '')
      let row = (await run(sql, [id])).rows[0]
      if (lock && !row) {
        // FOR UPDATE cannot reserve an absent phone or identity. Check again under a key lock.
        await run('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [name + ':' + id])
        row = (await run(sql, [id])).rows[0]
      }
      return decode(row)
    },
    // Lock and return the first of `ids` that no other transaction holds, or null. Never waits, so
    // requests choosing between the same rows in different orders cannot deadlock.
    async claimFirst(name, ids) {
      const sql =
        'SELECT * FROM ' +
        table(name) +
        ' WHERE _id=ANY($1::text[]) ORDER BY array_position($1::text[],_id) LIMIT 1 FOR UPDATE SKIP LOCKED'
      return decode((await run(sql, [ids])).rows[0])
    },
    async update(name, id, fields) {
      const params = [id]
      const set = Object.entries(fields)
        .map(([k, v]) => column(k) + '=$' + params.push(encode(k, v)))
        .join(',')
      const result = await run('UPDATE ' + table(name) + ' SET ' + set + ' WHERE _id=$1', params)
      if (!result.rowCount) throw Error('Missing row in ' + name)
    },
    async set(name, id, fields) {
      const { keys, values, sql } = insertion(name, id, fields)
      const replaced = [...new Set([...keys, ...(reset[name] || [])])]
      const changes = replaced.map((k) => column(k) + '=EXCLUDED.' + column(k)).join(',')
      await run(sql + ' ON CONFLICT (_id) DO UPDATE SET ' + changes, values)
      return id
    },
    // Insert under a fixed key, keeping any row already there. Needs only INSERT privilege.
    async add(name, id, fields) {
      const { values, sql } = insertion(name, id, fields)
      return (await run(sql + ' ON CONFLICT (_id) DO NOTHING', values)).rowCount > 0
    },
    async insert(name, fields) {
      const id = randomUUID()
      const { values, sql } = insertion(name, id, fields)
      await run(sql, values)
      return id
    },
    remove: (name, id) => run('DELETE FROM ' + table(name) + ' WHERE _id=$1', [id]),
  }
}
