// @ts-check
// Driver profile. Photo and tags change at once; plate, model, seats and papers wait for staff review.
const { randomUUID } = require('node:crypto')
const { verifyUploads } = require('./uploads')
const { ownedUploads } = require('../shared/postgres/index.cjs')
const { check } = require('../core/errors')
const { maskPhone } = require('./account')
const { transact } = require('../core/repository')
const { driverFor, blacklisted } = require('./drivers')
const { vehicle } = require('../shared/vehicle')
const {
  validFile,
  tagsInput,
  photosInput,
  expiryInput,
  seatsInput,
  expiryState,
} = require('../shared/documents')

// Photos are listed by kind only. The driver re-uploads rather than downloading old papers.
const kinds = (photos) => Object.keys(photos || {}).filter((k) => photos[k])

async function profile(db, uid) {
  const user = await db.read('users', uid)
  const d = await driverFor(db, uid, user)
  const now = Date.now()
  const pending = d.changes
    ? {
        plate: d.changes.plate || '',
        model: d.changes.vehicleModel || '',
        seats: d.changes.seats || 0,
        photos: kinds(d.changes.photos),
        expiry: d.changes.expiry || {},
        submittedAt: d.changedAt || 0,
      }
    : null
  return {
    name: d.name,
    // The same number the account page shows: the account's own, the driver record's only without one.
    phone: maskPhone(user.phone || d.phone),
    plate: d.plate,
    model: d.vehicleModel,
    seats: d.seats || 0,
    avatar: (await ownedUploads(db, uid, { avatar: d.avatar })).avatar || '',
    tags: d.tags || [],
    photos: kinds(d.photos),
    expiry: d.expiry || {},
    papers: expiryState(d.expiry, now),
    pending,
    changeReason: d.changes ? '' : d.changeReason || '',
  }
}

async function updateProfile(db, uid, input, cloud) {
  const patch = {}
  if (input.avatar !== undefined) {
    check(input.avatar === '' || validFile(input.avatar), '头像上传失败，请重新上传', 'INVALID')
    patch.avatar = input.avatar
  }
  if (input.tags !== undefined) {
    const tags = tagsInput(input.tags)
    check(tags, '最多选择 3 个服务标签', 'INVALID')
    patch.tags = tags
  }
  check(Object.keys(patch).length, '没有需要保存的内容', 'INVALID')
  const confirm = patch.avatar && (await verifyUploads(db, uid, { avatar: patch.avatar }, cloud))
  return transact(db, async (repo) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    if (confirm) await confirm(repo)
    await repo.update('drivers', d._id, patch)
    return {}
  })
}

// Key fields go to staff. A new request replaces one that has not been reviewed yet.
async function requestChange(db, uid, input, cloud) {
  const { photos, error } = photosInput(input.photos, [])
  check(photos, error, 'INVALID')
  const confirm = Object.keys(photos).length ? await verifyUploads(db, uid, photos, cloud) : null
  return transact(db, async (repo, now) => {
    const d = await driverFor(repo, uid, await repo.read('users', uid))
    const changes = {}
    if (input.plate !== undefined || input.model !== undefined) {
      const { fields, error } = vehicle(d.name, input.plate ?? d.plate, input.model ?? d.vehicleModel)
      check(fields, error, 'INVALID')
      if (fields.plate !== d.plate) {
        check(
          !(await blacklisted(repo, ['plate:' + fields.plate])),
          '该车牌暂不能使用，请联系客服',
          'INVALID',
        )
        changes.plate = fields.plate
      }
      if (fields.vehicleModel !== d.vehicleModel) changes.vehicleModel = fields.vehicleModel
    }
    if (input.seats !== undefined) {
      const seats = seatsInput(input.seats)
      check(seats, '请填写核载人数（1 至 9 人）', 'INVALID')
      if (seats !== d.seats) changes.seats = seats
    }
    if (confirm) {
      await confirm(repo)
      changes.photos = photos
    }
    if (input.expiry !== undefined) {
      const { expiry, error } = expiryInput(input.expiry, [], now)
      check(expiry, error, 'INVALID')
      if (Object.keys(expiry).length) changes.expiry = expiry
    }
    check(Object.keys(changes).length, '资料没有变化', 'INVALID')
    await repo.update('drivers', d._id, {
      changes,
      reviewRevision: randomUUID(),
      changedAt: now,
      changeReason: '',
    })
    return { status: 'pending' }
  })
}

module.exports = { profile, updateProfile, requestChange }
