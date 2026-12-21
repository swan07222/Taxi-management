// Carries out backups and restores requested in the staff console (系统设置 → 备份与恢复).
// Runs on a host that can reach the database, with pg_dump and pg_restore installed:
//   MAINTENANCE_DATABASE_URL=postgres://owner@host/db BACKUP_DIR=/var/backups/jdl node scripts/maintenance-worker.cjs
// It needs an owner connection (not jdl_admin); restores replace the jdl schema, so the
// console asks twice before queueing one. Run a single worker; --once processes one job and exits.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { connect } = require('../backend/cloudfunctions/admin/postgres.cjs')
const { deleteAccount } = require('../backend/cloudfunctions/orders/deletion')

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
// The job list describes the backups on disk, not the data, so a restore must not roll it back:
// an older copy would show this restore as never requested, hide later backups, and leave the job
// that took the dump marked running, which blocks every later job.
const jobFields = ['kind', 'status', 'file', 'note', 'adminId', 'createdAt', 'finishedAt']
async function jobHistory() {
  return db.find('maintenanceJobs', {}, { fields: ['_id', ...jobFields], limit: 10000 })
}
async function putBack(history) {
  for (const row of history)
    await db.set('maintenanceJobs', row._id, Object.fromEntries(jobFields.map((k) => [k, row[k] ?? null])))
}
// Accounts deleted since a backup was taken must not come back with a restore. The deletion log
// is kept out of every dump like the job list, and each account in it that the restore brought
// back (created before its deletion) is deleted again.
async function deletions() {
  return db.find('deletionLog', {}, { fields: ['_id', 'requestedAt'], limit: 100000 })
}
async function eraseAgain(log) {
  for (const row of log) await db.add('deletionLog', row._id, { requestedAt: row.requestedAt })
  let erased = 0
  for (const row of log) {
    const user = await db.read('users', row._id)
    if (!user || user.status === 'deleting' || !(user.createdAt <= row.requestedAt)) continue
    try {
      await deleteAccount(db, row._id)
    } catch {
      // An open booking in the backup blocks the normal path: freeze the account so the order
      // timer finishes the erasure once the booking has closed.
      await db.update('users', row._id, { status: 'deleting', token: require('node:crypto').randomUUID() })
    }
    erased++
  }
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
      tool('pg_dump', [
        '--format=custom',
        '--schema=jdl',
        '--exclude-table-data=jdl."maintenanceJobs"',
        '--exclude-table-data=jdl."deletionLog"',
        '--file',
        path.join(dir, file),
        toolUrl,
      ])
    } else {
      if (!safeName(file) || !fs.existsSync(path.join(dir, file))) throw Error('backup file not found')
      const history = await jobHistory()
      const erased = await deletions()
      tool('pg_restore', [
        '--clean',
        '--if-exists',
        '--single-transaction',
        '--schema=jdl',
        '--dbname',
        toolUrl,
        path.join(dir, file),
      ])
      await putBack(history)
      const again = await eraseAgain(erased)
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
