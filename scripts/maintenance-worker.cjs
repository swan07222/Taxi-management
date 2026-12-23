// Carries out backups and restores requested in the staff console (系统设置 → 备份与恢复).
// Runs on a host that can reach the database, with pg_dump and pg_restore installed:
//   MAINTENANCE_DATABASE_URL=postgres://owner@host/db BACKUP_DIR=/var/backups/jdl node scripts/maintenance-worker.cjs
// It needs an owner connection (not jdl_admin); restores replace the jdl schema, so the
// console asks twice before queueing one. Run a single worker; --once processes one job and exits.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { connect } = require('../backend/cloudfunctions/admin/shared/postgres/index.cjs')
const { deleteAccount } = require('../backend/cloudfunctions/orders/account/deletion')

const url = process.env.MAINTENANCE_DATABASE_URL
const dir = process.env.BACKUP_DIR
const bin = process.env.PG_BIN || ''
if (!url || !dir) {
  console.error('Set MAINTENANCE_DATABASE_URL and BACKUP_DIR')
  process.exit(1)
}
fs.mkdirSync(dir, { recursive: true })
const db = connect(url)
// The tools get the password through the environment, not the command line, where any local
// user could read it from the process list.
const target = new URL(url)
const password = decodeURIComponent(target.password)
target.password = ''
const toolUrl = target.href
const tool = (name, args) => {
  const result = spawnSync(path.join(bin, name), args, {
    encoding: 'utf8',
    timeout: 3600000,
    windowsHide: true,
    env: password ? { ...process.env, PGPASSWORD: password } : process.env,
  })
  if (result.error) throw result.error
  if (result.status)
    throw Error(name + ' exited ' + result.status + ': ' + (result.stderr || '').slice(0, 200))
}
const safeName = (file) => typeof file === 'string' && /^jdl-\d{8}-\d{6}\.dump$/.test(file)

async function next() {
  return db.runTransaction(async (tx) => {
    const job = (
      await tx.find('maintenanceJobs', { status: 'requested' }, { sort: [['createdAt', 'asc']], limit: 1 })
    )[0]
    if (job) await tx.update('maintenanceJobs', job._id, { status: 'running' })
    return job
  })
}
// The control schema survives pg_restore. The application must be offline during cutover.
async function eraseAgain() {
  let erased = 0
  const rows = await db.find('deletionLog', {}, { limit: null })
  for (const row of rows) {
    const user = await db.read('users', row._id)
    if (
      !user ||
      user.createdAt > row.requestedAt ||
      (user.status === 'blocked' && user.deletedAt && !user.phone)
    )
      continue
    try {
      await deleteAccount(db, row._id, undefined, row.requestedAt)
    } catch (error) {
      if (error.code !== 'ACTIVE_ORDER') throw error
      // No first-stage cleanup has run yet. Never resume this as a half-erased account.
      await db.update('users', row._id, {
        status: 'erase_pending',
        deletedAt: row.requestedAt,
        blocked: user.status === 'blocked' || user.blocked === true,
      })
    }
    erased++
  }
  if (await db.count('users', { status: 'erase_pending' }))
    throw Error('Pending restorations require booking reconciliation and an erasure sweep before cutover')
  return erased
}
// Keep the reason staff gave and add why the job failed.
const failure = (job, reason) => ((job.note ? job.note + '；' : '') + '失败：' + String(reason)).slice(0, 300)
async function run(job) {
  try {
    let file = job.file
    if (job.kind === 'backup') {
      const stamp = new Date(Date.now() + 28800000).toISOString().replace(/\D/g, '').slice(0, 14)
      file = 'jdl-' + stamp.slice(0, 8) + '-' + stamp.slice(8) + '.dump'
      tool('pg_dump', ['--format=custom', '--schema=jdl', '--file', path.join(dir, file), toolUrl])
    } else {
      if (!safeName(file) || !fs.existsSync(path.join(dir, file))) throw Error('backup file not found')
      const manifest = spawnSync(path.join(bin, 'pg_restore'), ['--list', path.join(dir, file)], {
        encoding: 'utf8',
        windowsHide: true,
      })
      if (
        manifest.status !== 0 ||
        !manifest.stdout.includes('TABLE jdl uploads ') ||
        !manifest.stdout.includes('TABLE jdl recordingBindings ') ||
        !manifest.stdout.includes('TABLE jdl confirmedUploads ') ||
        !manifest.stdout.includes('FUNCTION jdl erase_order_recordings() ') ||
        manifest.stdout.includes('TABLE jdl deletionLog ')
      )
        throw Error('Restore pre-019 backups in isolation and migrate first')
      // pg_restore cannot replace a table that a newer one refers to.
      const live = await db.pool.query("SELECT tablename FROM pg_tables WHERE schemaname='jdl'")
      const missing = live.rows
        .map((row) => row.tablename)
        .filter((name) => !manifest.stdout.includes('TABLE jdl ' + name + ' '))
      if (missing.length)
        throw Error(
          'Backup predates the current schema (no ' + missing.join(', ') + '). Restore in isolation',
        )
      tool('pg_restore', [
        '--clean',
        '--if-exists',
        '--single-transaction',
        '--schema=jdl',
        '--dbname',
        toolUrl,
        path.join(dir, file),
      ])
      const again = await eraseAgain()
      if (again) console.log(JSON.stringify({ event: 'maintenance.reerased', accounts: again }))
    }
    await db.update('maintenanceJobs', job._id, { status: 'done', file, finishedAt: Date.now() })
    console.log(JSON.stringify({ event: 'maintenance.done', kind: job.kind, file }))
  } catch (error) {
    await db.update('maintenanceJobs', job._id, {
      status: 'failed',
      note: failure(job, error.message),
      finishedAt: Date.now(),
    })
    console.error(JSON.stringify({ event: 'maintenance.failed', kind: job.kind, reason: error.message }))
  }
}
// A job left running by a worker that stopped mid-way would block every later job.
async function recover() {
  for (const job of await db.find('maintenanceJobs', { status: 'running' }, { limit: 100 }))
    await db.update('maintenanceJobs', job._id, {
      status: 'failed',
      note: failure(job, 'worker restarted'),
      finishedAt: Date.now(),
    })
}
async function loop() {
  await recover()
  const once = process.argv.includes('--once')
  for (;;) {
    const job = await next()
    if (job) await run(job)
    if (once) return
    if (!job) await new Promise((resolve) => setTimeout(resolve, 30000))
  }
}
loop().then(
  () => process.exit(0),
  (error) => {
    console.error(error)
    process.exit(1)
  },
)
