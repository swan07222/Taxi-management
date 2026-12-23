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
const { vehicle } = require('../shared/vehicle')
const { seatsInput, expiryInput } = require('../shared/documents')
function driverInput(data) {
  const { fields, error } = vehicle(data?.name, data?.plate, data?.vehicleModel)
  requireValue(fields, error)
  /** @type {Record<string, unknown>} */
  const result = { ...fields }
  if (data.seats !== undefined && data.seats !== '') {
    const seats = seatsInput(data.seats)
    requireValue(seats, '核载人数为 1 至 9 人')
    result.seats = seats
  }
  if (data.expiry !== undefined) {
    const { expiry, error: invalid } = expiryInput(data.expiry, [], Date.now(), true)
    requireValue(expiry, invalid)
    result.expiry = expiry
  }
  return result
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
const orderSummaryFields = [
  '_id',
  'driverId',
  'status',
  'pickupAddress',
  'destinationAddress',
  'createdAt',
  'passengerPhone',
  'areaId',
  'fare',
  'fault',
]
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
    boardedAt,
    areaId,
    fault,
  } = row
  const summary = {
    _id,
    driverId,
    status,
    pickupAddress,
    destinationAddress,
    createdAt,
    passengerPhone: mask(passengerPhone),
    areaId: areaId || '',
    fare: row.fare?.total ?? '',
    fault: fault || '',
  }
  return detail
    ? {
        ...summary,
        boardedAt,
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
const statuses = ['pending', 'accepted', 'arrived', 'riding', 'completed', 'cancelled', 'expired']
/** @param {{ date?: string, status?: string, driverId?: string, phone?: string, areaId?: string, from?: string, to?: string }} filter */
function filters({ date, status, driverId, phone, areaId, from, to }, command) {
  const query = {}
  if (date) {
    requireValue(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))
    const start = Date.parse(date + 'T00:00:00+08:00')
    // Date.parse normalizes impossible dates such as February 30.
    requireValue(Number.isFinite(start) && new Date(start + 28800000).toISOString().slice(0, 10) === date)
    query.createdAt = command.range(start, start + 86400000)
  }
  if (status) {
    requireValue(statuses.includes(status))
    query.status = status
  }
  if (driverId) query.driverId = value(driverId, 100)
  if (phone) {
    requireValue(typeof phone === 'string' && /^1\d{10}$/.test(phone))
    query.passengerPhone = phone
  }
  if (areaId) query.areaId = value(areaId, 100)
  // Address keywords match anywhere in the start or end address.
  if (from) query.pickupAddress = command.contains(value(from, 40))
  if (to) query.destinationAddress = command.contains(value(to, 40))
  return query
}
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
// Compared against when the account is unknown or disabled, so a wrong username costs as long
// as a wrong password. Nothing hashes to it: it was made from discarded random bytes.
const absentHash = '$2b$10$uHc0ehxDUrfrig9WZ/YHwOHhO2uPdNf6ghNh8x5nsK15rxPWXFBpi'
const audience = 'jindalai-admin'
const sessionMs = 2 * 3600000
// A page that watches for 紧急求助 renews its token, up to this long after the password was entered.
const maxSessionMs = 12 * 3600000
function sign(admin, startedAt, now) {
  const lifeMs = Math.min(sessionMs, startedAt + maxSessionMs - now)
  return jwt.sign({ sub: admin._id, version: admin.sessionVersion ?? 0, startedAt }, secret(), {
    algorithm: 'HS256',
    expiresIn: Math.floor(lifeMs / 1000),
    audience,
  })
}
/** The caller has already checked the session and the account. */
function renew(role, admin, session, now = Date.now()) {
  requireValue(role.permissions.includes('alerts'), '当前账号无需续期')
  requireValue(now < session.startedAt + maxSessionMs - 60000, '登录已满 12 小时，请重新登录')
  return { token: sign(admin, session.startedAt, now) }
}
async function issue(admin, password) {
  const usable = enabled(admin) && typeof admin.passwordHash === 'string'
  const matched =
    typeof password === 'string' &&
    Buffer.byteLength(password) <= 72 &&
    (await bcrypt.compare(password, usable ? admin.passwordHash : absentHash))
  requireValue(usable && matched, '账号或密码错误')
  const now = Date.now()
  return sign(admin, now, now)
}
function authenticate(auth) {
  const key = secret()
  try {
    if (!auth?.startsWith('Bearer ')) throw Error()
    const claims = jwt.verify(auth.slice(7), key, { algorithms: ['HS256'], audience })
    if (typeof claims.sub !== 'string' || !claims.exp) throw Error()
    // Tokens from before renewal existed carry no start time; they began when they were issued.
    return { id: claims.sub, version: claims.version ?? 0, startedAt: claims.startedAt ?? claims.iat * 1000 }
  } catch {
    throw Object.assign(Error('请重新登录'), { safe: true, status: 401 })
  }
}
// Staff passwords: 10 to 72 bytes with letters and digits.
function passwordInput(password) {
  requireValue(
    typeof password === 'string' &&
      password.length >= 10 &&
      Buffer.byteLength(password) <= 72 &&
      /[A-Za-z]/.test(password) &&
      /\d/.test(password),
    '密码至少 10 位，须同时包含字母和数字',
  )
  return password
}
const hashPassword = (password) => bcrypt.hash(passwordInput(password), 10)
module.exports = {
  hashPassword,
  statuses,
  authenticate,
  requireSession,
  issue,
  renew,
  requireValue,
  value,
  driverInput,
  settingsInput,
  mask,
  orderView,
  orderSummaryFields,
  filters,
}
