const { redact } = require('./operations')

const log = (db, adminId, action, target = '', detail = '') =>
  db.insert('adminLogs', {
    adminId,
    action,
    target: action === 'removeBlacklist' && target.startsWith('phone:') ? 'phone' : redact(target),
    detail: redact(detail),
    createdAt: Date.now(),
  })

module.exports = { log }
