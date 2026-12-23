// @ts-check
// The data dictionary, app versions and backup jobs (系统管理).
const { maxDictionaryItems } = require('../shared/contracts')
const { requireValue, value } = require('../core/policy')
const { pageOf } = require('../core/pagination')

// Lists the Mini Program reads. An empty list falls back to the built-in one.
const dictionaryKeys = {
  cancelReasons: '司机取消原因',
  declineReasons: '拒单原因',
  complaintCategories: '投诉类型',
  ratingTags: '评价标签',
  extraReasons: '附加费项目',
}
async function dictionary(db) {
  const rows = await db.find('dictionary', {}, { limit: 50 })
  const saved = Object.fromEntries(rows.map((r) => [r._id, r.items]))
  return {
    items: Object.entries(dictionaryKeys).map(([key, label]) => ({
      _id: key,
      label,
      items: Array.isArray(saved[key]) ? saved[key] : [],
    })),
  }
}
async function saveDictionary(tx, input) {
  const id = value(input.id, 40)
  requireValue(Object.hasOwn(dictionaryKeys, id), '字典项不存在')
  requireValue(
    Array.isArray(input.items) && input.items.length <= maxDictionaryItems,
    '每项最多 ' + maxDictionaryItems + ' 个选项',
  )
  const items = [...new Set(input.items.map((s) => value(s, 20)))]
  await tx.set('dictionary', id, { items })
  return dictionaryKeys[id] + '：' + (items.join('、') || '恢复默认')
}

// Mini Program releases. Clients older than `minimum` are asked to update.
const versionPattern = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/
const versions = (db, { offset = 0, before = undefined }) => pageOf(db, 'appVersions', {}, { offset, before })
async function saveVersion(tx, input, admin) {
  const version = value(input.version, 12)
  const minimum = value(input.minimum, 12)
  requireValue(versionPattern.test(version) && versionPattern.test(minimum), '版本号格式为 1.2.3')
  const n = (v) => v.split('.').reduce((sum, part) => sum * 1000 + Number(part), 0)
  requireValue(n(minimum) <= n(version), '最低版本不能高于当前版本')
  const notes = value(input.notes, 300)
  await tx.insert('appVersions', { version, minimum, notes, createdAt: Date.now(), adminId: admin._id })
  return '发布版本 ' + version + '（最低 ' + minimum + '）'
}

// Backups and restores are queued here and carried out by scripts/maintenance-worker.cjs, which
// runs next to the database with pg_dump and pg_restore.
const jobs = (db, { offset = 0, before = undefined }) => pageOf(db, 'maintenanceJobs', {}, { offset, before })
async function requestJob(tx, input, admin) {
  requireValue(['backup', 'restore'].includes(input.kind), '任务类型无效')
  await tx.advisory('maintenance:queue')
  const running = await tx.find(
    'maintenanceJobs',
    { status: tx.command.in(['requested', 'running']) },
    { limit: 1 },
  )
  requireValue(!running.length, '已有任务在进行中，请稍后')
  let file = null
  if (input.kind === 'restore') {
    file = value(input.file, 120)
    const done = await tx.find('maintenanceJobs', { kind: 'backup', status: 'done', file }, { limit: 1 })
    requireValue(done.length, '只能从已完成的备份恢复')
  }
  const note = value(input.note ?? '', 100, true)
  await tx.insert('maintenanceJobs', {
    kind: input.kind,
    status: 'requested',
    file,
    note,
    adminId: admin._id,
    createdAt: Date.now(),
  })
  return (input.kind === 'backup' ? '请求备份' : '请求恢复 ' + file) + (note ? '：' + note : '')
}
module.exports = { dictionary, saveDictionary, versions, saveVersion, jobs, requestJob }
