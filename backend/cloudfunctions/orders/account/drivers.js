const { randomUUID } = require('node:crypto')
const { verifyUploads } = require('./uploads')
const { ownedUploads } = require('../shared/postgres/index.cjs')
const { requireTerms } = require('../core/terms')
const { check } = require('../core/errors')
const { transact } = require('../core/repository')

const { vehicle } = require('../shared/vehicle')
const { photosInput, expiryInput, seatsInput, expiryState } = require('../shared/documents')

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
  const papers = photosInput(input.photos, [])
  check(papers.photos, papers.error, 'INVALID')
  const dates = expiryInput(input.expiry, [], now)
  check(dates.expiry, dates.error, 'INVALID')
  return { ...fields, seats, photos: papers.photos, expiry: dates.expiry }
}
// Expired papers stop a driver from going online or taking a call.
function requirePapers(driver, now) {
  const { expired } = expiryState(driver.expiry, now)
  check(!expired.length, '证照已过期，请在「司机资料」中更新后再接单', 'PAPERS_EXPIRED')
}
// Service areas an applicant may choose, so area-limited reviewers see the application.
async function serviceAreas(repo) {
  if (!repo.find) return []
  const rows = await repo.find(
    'areas',
    { kind: 'city', enabled: true },
    { fields: ['_id', 'name'], sort: [['name', 'asc']], limit: 100 },
  )
  return rows.map((row) => ({ id: row._id, name: row.name }))
}
// The applicant's own latest submission, to prefill the form after a rejection.
async function application(db, uid) {
  return transact(db, async (repo) => {
    const user = await repo.read('users', uid)
    check(user?.status === 'active', '账号不可用，请联系客服')
    const areas = await serviceAreas(repo)
    const id = user.applicationId || user.driverId
    const d = id ? await repo.read('drivers', id) : null
    if (!d || d.boundOpenid !== uid || d.status === 'deleted')
      return {
        status: 'none',
        name: '',
        plate: '',
        model: '',
        seats: 0,
        photos: {},
        expiry: {},
        reason: '',
        areaId: '',
        areas,
      }
    return {
      status: d.status,
      name: d.name || '',
      plate: d.plate || '',
      model: d.vehicleModel || '',
      seats: d.seats || 0,
      photos: await ownedUploads(repo, uid, d.photos),
      expiry: d.expiry || {},
      reason: d.status === 'rejected' ? d.reason || '' : '',
      areaId: d.areaId || '',
      areas,
    }
  })
}
// Staff blacklist phones and plates of banned drivers.
async function blacklisted(repo, keys) {
  if (!repo.find) return false
  const found = await repo.find('blacklist', { _id: repo.command.in(keys) }, { limit: 1, fields: ['_id'] })
  return found.length > 0
}
async function eligibleApplicant(repo, uid, plate) {
  const user = await repo.read('users', uid)
  check(user?.phone, '请先绑定手机号', 'PHONE_REQUIRED')
  check(user.status === 'active', '账号不可用，请联系客服')
  requireTerms(user)
  check(!user.driverId, '您已是认证司机', 'INVALID')
  check(
    !(await blacklisted(repo, ['phone:' + user.phone, 'plate:' + plate])),
    '该手机号或车牌暂不能申请，请联系客服',
    'INVALID',
  )
  return user
}
async function apply(db, uid, input, cloud) {
  const fields = applicationInput(input)
  await eligibleApplicant(db, uid, fields.plate)
  const confirm = await verifyUploads(db, uid, fields.photos, cloud)
  return transact(db, async (repo, now) => {
    const user = await eligibleApplicant(repo, uid, fields.plate)
    await confirm(repo)
    /** @type {Record<string, any>} */
    const reset = {
      ...fields,
      reviewRevision: randomUUID(),
      faceCheck: null,
      status: 'pending',
      reason: '',
      submittedAt: now,
    }
    if (input.areaId !== undefined && input.areaId !== '') {
      check(
        (await serviceAreas(repo)).some((a) => a.id === input.areaId),
        '请选择有效的服务区域',
        'INVALID',
      )
      reset.areaId = input.areaId
    }
    if (user.applicationId) {
      const current = await repo.read('drivers', user.applicationId)
      check(current?.boundOpenid === uid && current.phone === user.phone, '申请资料已变更', 'STATE_CHANGED')
      check(current.status !== 'pending', '申请正在审核中', 'INVALID')
      check(current.status === 'rejected', '申请资料已变更', 'STATE_CHANGED')
      // Papers are optional when applying. Keep those on file that this submission did not replace.
      reset.photos = { ...(await ownedUploads(repo, uid, current.photos)), ...fields.photos }
      reset.expiry = { ...(current.expiry || {}), ...fields.expiry }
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
module.exports = {
  activeDriver,
  driverFor,
  applicationInput,
  apply,
  application,
  requirePapers,
  blacklisted,
}
