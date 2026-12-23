// @ts-check
// Phones and plates that may not register as drivers again.
const { normalizePlate } = require('../shared/vehicle')
const { requireValue, value } = require('../core/policy')
const { pageOf } = require('../core/pagination')

// Blacklisted phones and plates cannot apply as drivers again.
const blacklist = (db, { offset = 0, before = undefined }) => pageOf(db, 'blacklist', {}, { offset, before })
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
// Approving a blacklisted phone or plate would undo the ban.
/** @param {any} tx @param {{ phone?: any, plate?: any }} identity */
async function requireNotBlacklisted(tx, { phone, plate }) {
  for (const key of [phone && 'phone:' + phone, plate && 'plate:' + plate])
    requireValue(!key || !(await tx.read('blacklist', key)), '该手机号或车牌在黑名单中，请先核实')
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
module.exports = { blacklist, saveBlacklist, removeBlacklist, addBlacklist, requireNotBlacklisted }
