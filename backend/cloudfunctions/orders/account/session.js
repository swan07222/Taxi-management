// @ts-check
const { acceptance, current } = require('../core/terms')
const { active, dispatchRadius } = require('../shared/dispatch')
const { transact, newest } = require('../core/repository')
const { expire, decode } = require('../core/model')
const { check } = require('../core/errors')
const { maskPhone } = require('./account')
const { dayStart, defaultHotline } = require('../shared/contracts')
const { currentScore } = require('../shared/quality')
const { phoneKey, consumeCode, requireVerified, isTestPhone, validPhone } = require('./sms')
const { activeDriver } = require('./drivers')
const { expiryState } = require('../shared/documents')
const { finishDeletion } = require('./deletion')
const { options, dispatchRules } = require('../core/config')

// The newest active announcement for this role. Area targeting uses the driver's service area.
/** @param {(string | undefined)[]} areas a city and possibly the key area inside it */
async function announcementFor(repo, settings, role, areas, now) {
  const c = repo.command
  const [match] = repo.find
    ? await repo.find(
        'announcements',
        c.and([
          { active: true, audience: c.in(['all', role]) },
          c.or(['', ...areas.filter(Boolean)].map((areaId) => ({ areaId }))),
          c.or([{ expiresAt: null }, { expiresAt: c.gt(now) }]),
        ]),
        {
          sort: newest,
          limit: 1,
        },
      )
    : []
  return match ? (match.title ? match.title + '：' : '') + match.content : settings?.announcement || ''
}
async function latestVersion(repo) {
  if (!repo.find) return undefined
  const [row] = await repo.find(
    'appVersions',
    {},
    {
      sort: newest,
      limit: 1,
    },
  )
  return row ? { latest: row.version, minimum: row.minimum, notes: row.notes } : undefined
}
async function acceptTerms(db, uid, input) {
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user?.status === 'active' && user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
    const fields = acceptance(input, now)
    if (!current(user)) await repo.update('users', uid, fields)
    return {}
  })
}
async function bindPhone(db, uid, input) {
  const { phone, code } = input
  check(validPhone(phone), '请输入正确的手机号', 'INVALID')
  const shared = isTestPhone(phone)
  // Check legacy users too. Only reveal a conflict after verifying the number.
  const taken = !shared && (await db.find('users', { phone }, { limit: 1 }))[0]
  const outcome = await transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(!user || user.status === 'active', '账号不可用，请联系客服')
    const terms = acceptance(input, now)
    const verification = await consumeCode(repo, now, uid, phone, code)
    if (verification !== 'ok') return verification
    check(!taken || taken._id === uid, '该手机号已绑定其他微信账号', 'INVALID')
    check(!user?.phone || user.phone === phone, '已绑定其他手机号，请联系客服', 'INVALID')
    if (!shared) {
      const id = phoneKey(phone)
      const row = await repo.read('smsPhones', id)
      check(!row?.boundTo || row.boundTo === uid, '该手机号已绑定其他微信账号', 'INVALID')
      if (row) await repo.update('smsPhones', id, { boundTo: uid })
      else await repo.set('smsPhones', id, { boundTo: uid, count: 0, day: 0 })
    }
    if (user)
      await repo.update('users', uid, {
        phone,
        sharedPhone: shared,
        ...terms,
        // Deleted while blocked and reinstated since: a new account, which a restored backup's list of
        // deletions must not erase again.
        ...(user.deletedAt ? { createdAt: now, deletedAt: null } : {}),
      })
    else
      await repo.set('users', uid, {
        sharedPhone: shared,
        role: 'passenger',
        status: 'active',
        phone,
        driverId: '',
        applicationId: '',
        activeOrderId: '',
        createdAt: now,
        ...terms,
      })
    return 'ok'
  })
  requireVerified(outcome)
  return { phone: maskPhone(phone) }
}
async function login(db, uid) {
  const repo = db
  let user = await repo.read('users', uid)
  check(user?.status !== 'erase_pending', '账号注销中', 'UNAUTHENTICATED')
  if (user?.status === 'deleting') {
    await finishDeletion(db, uid, user.token)
    user = await repo.read('users', uid)
  }
  if (!user)
    return {
      uid,
      verified: false,
      blocked: false,
      phone: '',
      driver: null,
      driverOrder: '',
      passengerOrder: '',
      application: null,
      radius: 0,
      announcement: '',
      city: '',
    }
  const settings = await repo.read('settings', 'default')
  const driver = await activeDriver(repo, uid, user)
  // Existing reservations must stay reachable during a configuration outage.
  check(
    user.activeOrderId ||
      driver?.activeOrderId ||
      (settings?.radiusMeters > 0 && settings.orderTimeoutSeconds > 0),
    '请联系管理员完成平台设置',
    'NOT_CONFIGURED',
  )
  let application = null
  const recordId = user.driverId || user.applicationId
  if (!driver && recordId) {
    const record = await repo.read('drivers', recordId)
    if (record && (record.status === 'pending' || record.status === 'rejected'))
      application = { status: record.status, reason: record.reason || '' }
    // Staff stopped this driver: the account page offers no new application.
    else if (record && (record.status === 'disabled' || record.status === 'banned'))
      application = { status: 'disabled', reason: record.reason || '' }
  }
  let activeId = user.activeOrderId || ''
  if (activeId) {
    const current = await transact(db, async (tx, now) =>
      expire(tx, decode(await tx.read('orders', activeId)), now),
    )
    if (!active(current)) activeId = ''
  }
  const needsConsent =
    user.status === 'active' && !!user.phone && !activeId && !driver?.activeOrderId && !current(user)
  const totals = {}
  if (driver) {
    const filter = {
      driverId: driver._id,
      status: 'completed',
      completedAt: db.command.gte(dayStart(Date.now())),
    }
    const rides = await db.find('orders', filter, { fields: ['fare'], limit: 501 })
    totals.count = rides.length > 500 ? await db.count('orders', filter) : rides.length
    if (
      rides.length <= 500 &&
      rides.every((r) => Number.isFinite(r.fare?.total) && Number.isFinite(r.fare?.meters))
    ) {
      totals.dailyFare = rides.reduce((n, r) => n + r.fare.total, 0)
      totals.dailyMeters = rides.reduce((n, r) => n + r.fare.meters, 0)
    }
  }
  return {
    uid,
    phone: maskPhone(user.phone),
    blocked: user.status === 'blocked',
    verified: !!user.phone && !needsConsent,
    needsConsent,
    passengerOrder: activeId,
    driverOrder: driver?.activeOrderId || '',
    driver: driver
      ? {
          name: driver.name,
          plate: driver.plate,
          online: driver.online === true,
          paused: driver.online === true && driver.paused === true,
          ...totals,
          papers: expiryState(driver.expiry, Date.now()),
          score: currentScore(driver, Date.now()),
          dispatchOff: driver.dispatchEnabled === false,
        }
      : null,
    application,
    radius: dispatchRadius(settings?.radiusMeters),
    announcement: await announcementFor(
      repo,
      settings,
      driver ? 'driver' : 'passenger',
      [driver?.areaId],
      Date.now(),
    ),
    city: settings?.serviceCity || '',
    nickname: user.nickname || '',
    dispatchMode: dispatchRules(settings, null).mode,
    options: await options(repo),
    hotline: settings?.hotline || defaultHotline,
    version: await latestVersion(repo),
  }
}
module.exports = { announcementFor, login, acceptTerms, bindPhone }
