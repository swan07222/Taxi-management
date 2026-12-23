// The PostgreSQL adapter: pool and transaction lifecycle around the queries in this folder.
// Copied into both cloud functions and the live gateway by scripts/sync-packages.cjs.
const { setTimeout: pause } = require('node:timers/promises')
const { Pool, types } = require('pg')
const { command } = require('./query.cjs')
const tables = require('./tables.cjs')
const dispatch = require('./dispatch.cjs')
const lifecycle = require('./lifecycle.cjs')
const privacy = require('./privacy.cjs')
const staffConsole = require('./console.cjs')
const { ownedUploads } = require('./uploads.cjs')

function repository(client, locked = false, postgis = false) {
  const run = (sql, values) => client.query(sql, values)
  return {
    command,
    ...tables(run, locked),
    ...dispatch(run, postgis),
    ...lifecycle(run),
    ...privacy(run),
    ...staffConsole(run),
  }
}
function connect(
  url = process.env.DATABASE_URL,
  postgis = process.env.APP_ENV === 'prod' || process.env.PG_POSTGIS === 'true',
) {
  if (!url) throw Error('Missing DATABASE_URL')
  const uri = new URL(url)
  if (!['postgres:', 'postgresql:'].includes(uri.protocol) || uri.search)
    throw Error('Expected PostgreSQL URL without query parameters')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname)
  const max = Number(process.env.PG_POOL_MAX ?? 4)
  if (!Number.isSafeInteger(max) || max < 1) throw Error('Invalid PG_POOL_MAX')
  const pool = new Pool({
    connectionString: url,
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    ssl: local ? false : { rejectUnauthorized: true, ca: process.env.PG_CA_PEM || undefined },
    statement_timeout: 10000,
    idle_in_transaction_session_timeout: 12000,
    types: {
      getTypeParser(oid, format) {
        if (oid === 20) return Number
        if (oid === 1016) return (s) => types.getTypeParser(oid, format)(s).map(Number)
        return types.getTypeParser(oid, format)
      },
    },
  })
  pool.on('error', (err) => console.error('PostgreSQL connection error', err.code))
  // Bound the checkout queue as well as the number of open connections.
  const queueLimit = Math.max(64, max * 8)
  let nextWarning = 0
  function admit() {
    if (pool.waitingCount < queueLimit) return
    if (Date.now() >= nextWarning) {
      nextWarning = Date.now() + 5000
      console.warn(JSON.stringify({ event: 'postgres.overloaded', max, waiting: pool.waitingCount }))
    }
    throw Object.assign(Error('PostgreSQL pool busy'), { code: 'POOL_BUSY' })
  }
  const queries = {
    async query(sql, params) {
      admit()
      return pool.query(sql, params)
    },
  }
  return {
    ...repository(queries, false, postgis),
    close: () => pool.end(),
    pool,
    async runTransaction(work, { readOnly = false } = {}) {
      for (let attempt = 0; ; attempt++) {
        admit()
        const client = await pool.connect()
        let discard = false
        // The pool stops listening once a client is checked out. Without a listener, a dropped
        // connection is an unhandled 'error' event and ends the whole process.
        const dropped = (err) => {
          discard = true
          console.error('PostgreSQL connection error', err.code)
        }
        client.on('error', dropped)
        try {
          await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
          const tx = repository(client, !readOnly, postgis)
          const result = await work({ ...tx, readOnly })
          await client.query('COMMIT')
          return result
        } catch (err) {
          try {
            await client.query('ROLLBACK')
          } catch (rollbackError) {
            console.error(JSON.stringify({ event: 'postgres.rollback_failed', code: rollbackError.code }))
            discard = true
          }
          if (attempt >= 4 || !['40001', '40P01'].includes(err.code)) throw err
        } finally {
          client.release(discard)
          // A discarded client is still closing and may yet report an error.
          if (!discard) client.removeListener('error', dropped)
        }
        await pause((10 + Math.random() * 20) * 2 ** attempt)
      }
    },
  }
}
module.exports = { connect, command, repository, ownedUploads }
