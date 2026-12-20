const { authorize, permissions, redact } = require('./operations')
const {
  authenticate,
  requireSession,
  issue,
  requireValue,
  value,
  settingsInput,
  orderView,
} = require('./policy')
const { overdue } = require('./recovery')
const { dispatch } = require('./dispatch')
const { dashboard } = require('./dashboard')
const { log } = require('./audit')
const { list } = require('./lists')
const { mutate, isMutation } = require('./mutations')

async function handleAdmin(db, auth, input) {
  requireValue(input && typeof input.action === 'string' && !Array.isArray(input))
  const { action, id } = input
  if (action === 'login') {
    const username = value(input.username, 60)
    const admin = (await db.find('admins', { username }, { limit: 1 }))[0]
    const token = await issue(admin, input.password)
    await log(db, admin._id, 'login')
    return { token, permissions: permissions(admin) }
  }
  const session = authenticate(auth)
  if (isMutation(action)) return mutate(db, session, input)
  const adminId = session.id
  const admin = await db.read('admins', adminId)
  requireSession(admin, session)
  authorize(admin, action)
  switch (action) {
    case 'dispatch':
      return dispatch(db, Date.now(), input.bounds)
    case 'pendingCount':
      return { pending: await db.count('drivers', { status: 'pending' }) }
    case 'dashboard':
      return dashboard(db, Date.now())
    case 'settings': {
      const data = await db.read('settings', 'default')
      return data
        ? settingsInput(
            { ...data, radiusMeters: Math.min(2500, data.radiusMeters) },
            { allowEmptyCity: true },
          )
        : { radiusMeters: 2500, orderTimeoutSeconds: 300, serviceCity: '', announcement: '' }
    }
    case 'orderDetail': {
      const row = await db.read('orders', value(id, 100))
      requireValue(row, '订单不存在')
      const driver = row.driverId ? await db.read('drivers', row.driverId) : null
      await log(db, adminId, action, id)
      return {
        ...orderView(row, true),
        reason: redact(row.reason),
        canResolve: admin.canResolveOrders === true && overdue(row, Date.now()),
        driver: driver ? driver.name + ' · ' + driver.plate : '—',
      }
    }
    default:
      return list(db, adminId, input, Date.now())
  }
}
module.exports = { handleAdmin, dashboard }
