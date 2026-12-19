// @ts-check
// Identity: every user is a WeChat user. A phone is bound by SMS code. Drivers apply in the
// Mini Program and an administrator approves or rejects; administrators never create accounts.
const { repository, transact } = require('./repository')
const { expire, decode } = require('./service')
const { check } = require('./errors')
const { consumeCode, dayStart, isTestPhone, validPhone } = require('./sms')

const mask = (phone) => (phone ? phone.slice(0, 3) + '****' + phone.slice(-4) : '')
const PLATE = /^[\u4e00-\u9fa5][A-Z][A-Z0-9·]{5,7}$/

async function driverFor(repo, uid, user) {
  check(user?.status === 'active' && user.role === 'driver' && user.driverId)
  const driver = await repo.read('drivers', user.driverId)
  check(
    driver?.boundOpenid === uid && driver.status === 'active' && driver.phone === user.phone,
    '接单资格已变更，请重新登录',
    'DRIVER_REVOKED',
  )
  return driver
}
// Like driverFor, but a suspended driver can still use the passenger side.
async function activeDriver(repo, uid, user) {
  if (user.status !== 'active' || user.role !== 'driver' || !user.driverId) return null
  const driver = await repo.read('drivers', user.driverId)
  return driver?.boundOpenid === uid && driver.status === 'active' && driver.phone === user.phone
    ? driver
    : null
}
async function ensureUser(db, uid) {
  return transact(db, async (repo, now) => {
    const existing = await repo.read('users', uid)
    if (existing) return existing
    const row = {
      _openid: uid,
      role: 'passenger',
      status: 'active',
      phone: '',
      driverId: '',
      applicationId: '',
      activeOrderId: '',
      createdAt: now,
    }
    await repo.set('users', uid, row)
    return row
  })
}
async function bindPhone(db, uid, { phone, code }) {
  check(validPhone(phone), '请输入正确的手机号', 'INVALID')
  // The shared test number may be bound by several WeChat accounts (e.g. each reviewer).
  if (!isTestPhone(phone)) {
    const taken = (await db.collection('users').where({ phone }).limit(1).get()).data[0]
    check(!taken || taken._id === uid, '该手机号已绑定其他微信账号', 'INVALID')
  }
  await consumeCode(db, uid, phone, code)
  return transact(db, async (repo) => {
    const user = await repo.read('users', uid)
    check(user && user.status === 'active', '账号不可用，请联系客服')
    check(!user.phone || user.phone === phone, '已绑定其他手机号，请联系客服', 'INVALID')
    if (!user.phone) await repo.update('users', uid, { phone })
    return { phone: mask(phone) }
  })
}
function applicationInput(input) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '')
  const name = text(input.name)
  const plate = text(input.plate).toUpperCase().replace(/\s/g, '')
  const model = text(input.model)
  check(name.length >= 2 && name.length <= 30, '请填写真实姓名', 'INVALID')
  check(PLATE.test(plate), '请填写正确的车牌号，如 吉H12345', 'INVALID')
  check(model.length >= 2 && model.length <= 50, '请填写车型，如 大众捷达', 'INVALID')
  return { name, plate, vehicleModel: model }
}
async function apply(db, uid, input) {
  const fields = applicationInput(input)
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user && user.status === 'active', '账号不可用，请联系客服')
    check(user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
    check(!user.driverId, '您已是认证司机', 'INVALID')
    const reset = { ...fields, status: 'pending', reason: '', submittedAt: now }
    if (user.applicationId) {
      const current = await repo.read('drivers', user.applicationId)
      check(current?.status !== 'pending', '申请正在审核中', 'INVALID')
      if (current?.status === 'rejected') {
        await repo.update('drivers', user.applicationId, reset)
        return { status: 'pending' }
      }
    }
    const id = await repo.insert('drivers', {
      ...reset,
      phone: user.phone,
      boundOpenid: uid,
      online: false,
      lastSeenAt: 0,
      activeOrderId: '',
      createdAt: now,
    })
    await repo.update('users', uid, { applicationId: id })
    return { status: 'pending' }
  })
}
async function login(db, uid) {
  const repo = repository(db)
  const user = (await repo.read('users', uid)) || (await ensureUser(db, uid))
  const settings = await repo.read('settings', 'default')
  check(
    settings?.radiusMeters > 0 && settings.orderTimeoutSeconds > 0,
    '请联系管理员完成平台设置',
    'NOT_CONFIGURED',
  )
  const driver = await activeDriver(repo, uid, user)
  let application = null
  if (!driver && user.applicationId) {
    const record = await repo.read('drivers', user.applicationId)
    if (record && (record.status === 'pending' || record.status === 'rejected'))
      application = { status: record.status, reason: record.reason || '' }
  }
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
    application,
    radius: settings.radiusMeters,
    announcement: settings.announcement || '',
    city: settings.serviceCity || '',
  }
}
// Account deletion (注销): required for a Mini Program with registration. Personal data is erased;
// order rows stay for operations records but lose the phone and the link to the WeChat identity.
async function deleteAccount(db, uid) {
  await transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user, '账号不存在', 'INVALID')
    if (user.activeOrderId) {
      const order = await expire(repo, decode(await repo.read('orders', user.activeOrderId)), now)
      check(!['pending', 'accepted', 'arrived'].includes(order.status), '请先完成或取消当前叫车', 'ACTIVE_ORDER')
    }
    const driverId = user.driverId || user.applicationId
    if (driverId) {
      const driver = await repo.read('drivers', driverId)
      check(!driver?.activeOrderId, '请先完成当前订单', 'ACTIVE_ORDER')
      if (driver)
        await repo.update('drivers', driverId, {
          status: 'deleted',
          name: '已注销',
          phone: '',
          boundOpenid: '',
          online: false,
          lastSeenAt: 0,
          deletedAt: now,
        })
    }
    // A banned account keeps a bare record (WeChat ID only) so deleting cannot lift the ban.
    if (user.status === 'blocked')
      await repo.update('users', uid, { phone: '', driverId: '', applicationId: '', role: 'passenger', deletedAt: now })
    else await repo.remove('users', uid)
    if (await repo.read('smsCodes', uid)) await repo.remove('smsCodes', uid)
  })
  await db
    .collection('orders')
    .where({ passengerOpenid: uid })
    .update({ data: { passengerOpenid: '', passengerPhone: '' } })
  await db.collection('feedback').where({ openid: uid }).update({ data: { openid: '' } })
  return { deleted: true }
}
module.exports = { login, deleteAccount, bindPhone, apply, applicationInput, driverFor, ensureUser, dayStart, mask }
