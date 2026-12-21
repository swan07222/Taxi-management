// Carries out backups and restores requested in the staff console (系统设置 → 备份与恢复).
// Runs on a host that can reach the database, with pg_dump and pg_restore installed:
//   MAINTENANCE_DATABASE_URL=postgres://owner@host/db BACKUP_DIR=/var/backups/jdl node scripts/maintenance-worker.cjs
// It needs an owner connection (not jdl_admin); restores replace the jdl schema, so the
// console asks twice before queueing one. Use --once to process one job and exit.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { connect } = require('../backend/cloudfunctions/admin/postgres.cjs')

const url = process.env.MAINTENANCE_DATABASE_URL
const dir = process.env.BACKUP_DIR
const bin = process.env.PG_BIN || ''
if (!url || !dir) {
  console.error('Set MAINTENANCE_DATABASE_URL and BACKUP_DIR')
  process.exit(1)
}
fs.mkdirSync(dir, { recursive: true })
const db = connect(url)
const tool = (name, args) => {
  const result = spawnSync(path.join(bin, name), args, {
    encoding: 'utf8',
    timeout: 3600000,
    windowsHide: true,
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
async function run(job) {
  try {
    let file = job.file
    if (job.kind === 'backup') {
      const stamp = new Date(Date.now() + 28800000).toISOString().replace(/\D/g, '').slice(0, 14)
      file = 'jdl-' + stamp.slice(0, 8) + '-' + stamp.slice(8) + '.dump'
      tool('pg_dump', ['--format=custom', '--schema=jdl', '--file', path.join(dir, file), url])
    } else {
      if (!safeName(file) || !fs.existsSync(path.join(dir, file))) throw Error('backup file not found')
      tool('pg_restore', [
        '--clean',
        '--if-exists',
        '--single-transaction',
        '--schema=jdl',
        '--dbname',
        url,
        path.join(dir, file),
      ])
    }
    await db.update('maintenanceJobs', job._id, { status: 'done', file, finishedAt: Date.now() })
    console.log(JSON.stringify({ event: 'maintenance.done', kind: job.kind, file }))
  } catch (error) {
    await db.update('maintenanceJobs', job._id, {
      status: 'failed',
      note: String(error.message).slice(0, 100),
      finishedAt: Date.now(),
    })
    console.error(JSON.stringify({ event: 'maintenance.failed', kind: job.kind, reason: error.message }))
  }
}
async function loop() {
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
