const { requireTerms } = require('./terms')
const { check } = require('./errors')
const { transact } = require('./repository')

const { vehicle } = require('./contracts')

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
function applicationInput(input) {
  const { fields, error } = vehicle(input.name, input.plate, input.model)
  check(fields, error, 'INVALID')
  return fields
}
async function apply(db, uid, input) {
  const fields = applicationInput(input)
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user?.phone, '请先绑定手机号', 'PHONE_REQUIRED')
    check(user.status === 'active', '账号不可用，请联系客服')
    requireTerms(user)
    check(!user.driverId, '您已是认证司机', 'INVALID')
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
module.exports = { activeDriver, driverFor, applicationInput, apply }
