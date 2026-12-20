const jwt = require('jsonwebtoken')
const bcrypt = require('bcryptjs')
function requireValue(ok, message = '参数不正确') {
  if (!ok) throw Object.assign(new Error(message), { safe: true })
}
function value(s, max = 80, optional = false) {
  requireValue(typeof s === 'string' && (optional || s.trim().length > 0) && s.length <= max)
  return s.trim()
}
// Drivers apply in the Mini Program with an SMS-verified phone. Administrators can correct the
// vehicle details but never set or change the phone, and never create an account.
const { vehicle } = require('./contracts')
function driverInput(data) {
  const { fields, error } = vehicle(data?.name, data?.plate, data?.vehicleModel)
  requireValue(fields, error)
  return fields
}
const maxDatabaseInteger = 2147483647
function settingsInput(data, { allowEmptyCity = false } = {}) {
  requireValue(data && typeof data === 'object')
  const { radiusMeters, orderTimeoutSeconds } = data
  requireValue(
    Number.isSafeInteger(radiusMeters) &&
      radiusMeters > 0 &&
      radiusMeters <= 2500 &&
      Number.isSafeInteger(orderTimeoutSeconds) &&
      orderTimeoutSeconds > 0 &&
      orderTimeoutSeconds <= maxDatabaseInteger,
    '接单半径为 1 至 2500 米，等待时限须为正整数',
  )
  return {
    radiusMeters,
    orderTimeoutSeconds,
    serviceCity: value(data.serviceCity, 40, allowEmptyCity),
    announcement: value(data.announcement, 200, true),
  }
}
const mask = (number) => (/^1\d{10}$/.test(number) ? number.slice(0, 3) + '****' + number.slice(7) : '—')
function orderView(row, detail = false) {
  const {
    _id,
    driverId,
    status,
    pickupAddress,
    destinationAddress,
    createdAt,
    passengerPhone,
    expiresAt,
    acceptedAt,
    arrivedAt,
    cancelledAt,
    completedAt,
    expiredAt,
    cancelBy,
    reason,
  } = row
  const summary = {
    _id,
    driverId,
    status,
    pickupAddress,
    destinationAddress,
    createdAt,
    passengerPhone: mask(passengerPhone),
  }
  return detail
    ? {
        ...summary,
        expiresAt,
        acceptedAt,
        arrivedAt,
        cancelledAt,
        completedAt,
        expiredAt,
        cancelBy,
        reason,
      }
    : summary
}
/** @param {{ date?: string, status?: string, driverId?: string, phone?: string }} filter */
function filters({ date, status, driverId, phone }, command) {
  const query = {}
  if (date) {
    requireValue(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))
    const start = Date.parse(date + 'T00:00:00+08:00')
    // Date.parse normalizes impossible dates such as February 30.
    requireValue(Number.isFinite(start) && new Date(start + 28800000).toISOString().slice(0, 10) === date)
    query.createdAt = command.range(start, start + 86400000)
  }
  if (status) {
    requireValue(['pending', 'accepted', 'arrived', 'completed', 'cancelled', 'expired'].includes(status))
    query.status = status
  }
  if (driverId) query.driverId = value(driverId, 100)
  if (phone) {
    requireValue(typeof phone === 'string' && /^1\d{10}$/.test(phone))
    query.passengerPhone = phone
  }
  return query
}
const audience = 'jindalai-admin'
function secret() {
  const key = process.env.ADMIN_TOKEN_SECRET
  requireValue(key && Buffer.byteLength(key) >= 32, '管理服务尚未配置')
  return key
}
// Older admin documents omit both fields. New sessions carry the current revision.
function enabled(admin) {
  return (
    !!admin &&
    (admin.status === undefined || admin.status === 'active') &&
    Number.isSafeInteger(admin.sessionVersion ?? 0) &&
    (admin.sessionVersion ?? 0) >= 0
  )
}
function requireSession(admin, session) {
  if (!enabled(admin) || (admin.sessionVersion ?? 0) !== session.version)
    throw Object.assign(Error('请重新登录'), { safe: true, status: 401 })
}
async function issue(admin, password) {
  const valid =
    enabled(admin) &&
    typeof admin.passwordHash === 'string' &&
    typeof password === 'string' &&
    Buffer.byteLength(password) <= 72 &&
    (await bcrypt.compare(password, admin.passwordHash))
  requireValue(valid, '账号或密码错误')
  return jwt.sign({ sub: admin._id, version: admin.sessionVersion ?? 0 }, secret(), {
    algorithm: 'HS256',
    expiresIn: '2h',
    audience,
  })
}
function authenticate(auth) {
  const key = secret()
  try {
    if (!auth?.startsWith('Bearer ')) throw Error()
    const claims = jwt.verify(auth.slice(7), key, { algorithms: ['HS256'], audience })
    if (typeof claims.sub !== 'string' || !claims.exp) throw Error()
    return { id: claims.sub, version: claims.version ?? 0 }
  } catch {
    throw Object.assign(Error('请重新登录'), { safe: true, status: 401 })
  }
}
module.exports = {
  authenticate,
  requireSession,
  issue,
  requireValue,
  value,
  driverInput,
  settingsInput,
  mask,
  orderView,
  filters,
}
