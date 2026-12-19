const { repository, transact } = require('./repository')
const { expire, decode, check } = require('./service')
const mask = (phone) => (phone ? phone.slice(0, 3) + '****' + phone.slice(-4) : '')
function dayStart(now) {
  return Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
}
async function driverFor(repo, uid, user) {
  check(user?.status === 'active' && user.role === 'driver' && user.driverId)
  const driver = await repo.read('drivers', user.driverId)
  check(
    driver?.boundOpenid === uid && driver.status === 'active' && driver.phone === user.phone,
    '接单资格已变更，请重新登录',
  )
  return driver
}
// An indexed lookup identifies a candidate. The transaction verifies the phone and exclusive binding again.
async function bind(repo, uid, phone, candidate, now) {
  const current = await repo.read('users', uid)
  if (current?.status === 'blocked') return current
  const user = current || {
    _openid: uid,
    role: 'passenger',
    status: 'active',
    createdAt: now,
    activeOrderId: '',
  }
  if (user.phone && phone) check(user.phone === phone, '已验证的手机号不一致')
  const number = user.phone || phone || ''
  if (!phone && user.phone) return user
  const driver = candidate ? await repo.read('drivers', candidate) : null
  const eligible = number && driver?.phone === number && driver.status === 'active'
  if (eligible) {
    check(!driver.boundOpenid || driver.boundOpenid === uid, '司机账号已绑定，请联系客服')
    if (!driver.boundOpenid) await repo.update('drivers', candidate, { boundOpenid: uid })
  }
  const patch = {
    phone: number,
    role: eligible ? 'driver' : 'passenger',
    driverId: eligible ? candidate : '',
  }
  if (!current) await repo.set('users', uid, { ...user, ...patch })
  else if (Object.keys(patch).some((k) => patch[k] !== user[k])) await repo.update('users', uid, patch)
  return { ...user, ...patch }
}
async function login(db, cloud, uid, input) {
  const repo = repository(db)
  const previous = await repo.read('users', uid)
  let number = previous?.phone
  if (!number && input.code) {
    check(typeof input.code === 'string' && input.code.length < 512)
    const response = await cloud.openapi.phonenumber.getPhoneNumber({ code: input.code })
    number = response.phoneInfo?.purePhoneNumber
    check(typeof number === 'string' && /^1\d{10}$/.test(number), '手机号验证失败，请重试')
  }
  const candidate = number
    ? (await db.collection('drivers').where({ phone: number, status: 'active' }).limit(1).get()).data[0]
        ?._id
    : null
  const user = await transact(db, (tx, now) => bind(tx, uid, number, candidate, now))
  const settings = await repo.read('settings', 'default')
  check(settings?.radiusMeters > 0 && settings.orderTimeoutSeconds > 0, '请联系管理员完成平台设置')
  const driver =
    user.role === 'driver' && user.status === 'active' ? await driverFor(repo, uid, user) : null
  let activeId = user.activeOrderId || ''
  if (activeId) {
    const current = await transact(db, async (tx, now) =>
      expire(tx, decode(await tx.read('orders', activeId)), now),
    )
    if (['expired', 'cancelled', 'completed'].includes(current.status)) activeId = ''
  }
  const count = driver
    ? (
        await db
          .collection('orders')
          .where({
            driverId: driver._id,
            status: 'completed',
            completedAt: db.command.gte(dayStart(Date.now())),
          })
          .count()
      ).total
    : 0
  return {
    uid,
    phone: mask(user.phone),
    blocked: user.status === 'blocked',
    verified: !!user.phone,
    passengerOrder: activeId,
    driverOrder: driver?.activeOrderId || '',
    driver: driver
      ? { name: driver.name, plate: driver.plate, online: driver.online === true, count }
      : null,
    radius: settings.radiusMeters,
    announcement: settings.announcement || '',
    city: settings.serviceCity || '',
  }
}
module.exports = { login, bind, driverFor, dayStart }
