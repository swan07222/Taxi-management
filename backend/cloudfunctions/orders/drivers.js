const { requireTerms } = require('./terms')
const { check } = require('./errors')
const { transact } = require('./repository')

const { vehicle } = require('./vehicle')
const { photosInput, expiryInput, seatsInput, expiryState, photoKinds, datedKinds } = require('./documents')

async function driverFor(repo, uid, user) {
  check(user?.status === 'active' && user.role === 'driver' && user.driverId)
  const driver = await activeDriver(repo, uid, user)
  check(driver, '接单资格已变更，请重新登录', 'DRIVER_REVOKED')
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
function applicationInput(input, now = Date.now()) {
  const { fields, error } = vehicle(input.name, input.plate, input.model)
  check(fields, error, 'INVALID')
  const seats = seatsInput(input.seats)
  check(seats, '请填写核载人数（1 至 9 人）', 'INVALID')
  const papers = photosInput(input.photos, photoKinds)
  check(papers.photos, papers.error, 'INVALID')
  const dates = expiryInput(input.expiry, datedKinds, now)
  check(dates.expiry, dates.error, 'INVALID')
  return { ...fields, seats, photos: papers.photos, expiry: dates.expiry }
}
// Expired papers stop a driver from going online or taking a call.
function requirePapers(driver, now) {
  const { expired } = expiryState(driver.expiry, now)
  check(!expired.length, '证照已过期，请在「司机资料」中更新后再接单', 'PAPERS_EXPIRED')
}
async function apply(db, uid, input) {
  const fields = applicationInput(input)
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user?.phone, '请先绑定手机号', 'PHONE_REQUIRED')
    check(user.status === 'active', '账号不可用，请联系客服')
    requireTerms(user)
    check(!user.driverId, '您已是认证司机', 'INVALID')
    // Staff blacklist phones and plates of banned drivers.
    if (repo.find) {
      const banned = await repo.find(
        'blacklist',
        { _id: repo.command.in(['phone:' + user.phone, 'plate:' + fields.plate]) },
        { limit: 1, fields: ['_id'] },
      )
      check(!banned.length, '该手机号或车牌暂不能申请，请联系客服', 'INVALID')
    }
    const reset = { ...fields, status: 'pending', reason: '', submittedAt: now }
    if (user.applicationId) {
      const current = await repo.read('drivers', user.applicationId)
      check(current?.boundOpenid === uid && current.phone === user.phone, '申请资料已变更', 'STATE_CHANGED')
      check(current.status !== 'pending', '申请正在审核中', 'INVALID')
      check(current.status === 'rejected', '申请资料已变更', 'STATE_CHANGED')
      await repo.update('drivers', user.applicationId, reset)
      return { status: 'pending' }
    }
    const id = await repo.insert('drivers', {
      ...reset,
      phone: user.phone,
      boundOpenid: uid,
      online: false,
      activeOrderId: '',
      createdAt: now,
    })
    await repo.update('users', uid, { applicationId: id })
    return { status: 'pending' }
  })
}
module.exports = { activeDriver, driverFor, applicationInput, apply, requirePapers }
