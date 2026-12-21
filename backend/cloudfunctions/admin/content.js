// @ts-check
// Announcements, the data dictionary, app versions, backups and the registration blacklist.
const { requireValue, value } = require('./policy')
const { inScope } = require('./operations')
const { normalizePlate } = require('./vehicle')

const page = 20
const newest = [
  ['createdAt', 'desc'],
  ['_id', 'desc'],
]
const pageOf = async (db, table, query, offset) => {
  requireValue(Number.isSafeInteger(offset) && offset >= 0)
  const rows = await db.find(table, query, { sort: newest, limit: page, offset })
  return { items: rows, more: rows.length === page }
}

// Announcements target passengers, drivers or both, optionally one area. The newest active one
// that matches is shown in the Mini Program; older ones stay as history.
const announcements = (db, { offset = 0 }) => pageOf(db, 'announcements', {}, offset)
// A role limited to some areas posts and withdraws announcements of those areas only.
async function saveAnnouncement(tx, input, admin, role) {
  if (input.id) {
    const id = value(input.id, 100)
    const row = await tx.read('announcements', id)
    requireValue(row, '公告不存在')
    inScope(role, row.areaId)
    requireValue(typeof input.active === 'boolean')
    await tx.update('announcements', id, { active: input.active })
    return (input.active ? '重新发布：' : '撤下：') + row.title
  }
  const title = value(input.title, 30)
  const content = value(input.content, 500)
  requireValue(['all', 'passenger', 'driver'].includes(input.audience), '请选择公告对象')
  const areaId = input.areaId ? value(input.areaId, 100) : ''
  inScope(role, areaId)
  if (areaId) requireValue(await tx.read('areas', areaId), '区域不存在')
  const expiresAt = input.expiresAt ?? null
  requireValue(
    expiresAt === null || (Number.isSafeInteger(expiresAt) && expiresAt > Date.now()),
    '截止时间须晚于现在',
  )
  await tx.insert('announcements', {
    title,
    content,
    audience: input.audience,
    areaId,
    active: true,
    adminId: admin._id,
    createdAt: Date.now(),
    expiresAt,
  })
  return '发布公告：' + title
}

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
  requireValue(Array.isArray(input.items) && input.items.length <= 20, '每项最多 20 个选项')
  const items = [...new Set(input.items.map((s) => value(s, 20)))]
  await tx.set('dictionary', id, { items })
  return dictionaryKeys[id] + '：' + (items.join('、') || '恢复默认')
}

// Mini Program releases. Clients older than `minimum` are asked to update.
const versionPattern = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/
const versions = (db, { offset = 0 }) => pageOf(db, 'appVersions', {}, offset)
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
const jobs = (db, { offset = 0 }) => pageOf(db, 'maintenanceJobs', {}, offset)
async function requestJob(tx, input, admin) {
  requireValue(['backup', 'restore'].includes(input.kind), '任务类型无效')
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

// Blacklisted phones and plates cannot apply as drivers again.
const blacklist = (db, { offset = 0 }) => pageOf(db, 'blacklist', {}, offset)
function blacklistKey(kind, raw) {
  if (kind === 'phone') {
    const phone = value(raw, 11)
    requireValue(/^1\d{10}$/.test(phone), '手机号格式不正确')
    return 'phone:' + phone
  }
  requireValue(kind === 'plate', '类型无效')
  const plate = normalizePlate(value(raw, 12))
  requireValue(plate, '车牌格式不正确')
  return 'plate:' + plate
}
async function addBlacklist(tx, kind, raw, reason, adminId) {
  const id = blacklistKey(kind, raw)
  // Staff may insert and delete blacklist rows but never update them; an existing entry is kept.
  await tx.add('blacklist', id, { kind, reason, adminId, createdAt: Date.now() })
  return id
}
async function saveBlacklist(tx, input, admin) {
  const reason = value(input.reason, 60)
  const id = await addBlacklist(tx, input.kind, input.value, reason, admin._id)
  return '加入黑名单 ' + id.replace(/^phone:(\d{3})\d{4}/, 'phone:$1****') + '：' + reason
}
async function removeBlacklist(tx, input) {
  const id = value(input.id, 40)
  requireValue(await tx.read('blacklist', id), '记录不存在')
  await tx.remove('blacklist', id)
  return '移出黑名单 ' + id.replace(/^phone:(\d{3})\d{4}/, 'phone:$1****')
}

module.exports = {
  announcements,
  saveAnnouncement,
  dictionary,
  saveDictionary,
  versions,
  saveVersion,
  jobs,
  requestJob,
  blacklist,
  saveBlacklist,
  removeBlacklist,
  addBlacklist,
}
