const { randomUUID } = require('node:crypto')
const { transact } = require('../core/repository')
const { notify } = require('./integrations')

const leaseMs = 90000
const maxAgeMs = 300000
const maxAttempts = 3

// The order status each notice is about, and when that status began.
const notices = {
  accepted: { live: (o) => o.status === 'accepted', since: (o) => o.acceptedAt, driver: true },
  arrived: { live: (o) => o.status === 'arrived', since: (o) => o.arrivedAt, driver: true },
  closed: {
    live: (o) => o.status === 'cancelled' || o.status === 'expired',
    since: (o) => o.cancelledAt || o.expiredAt,
    driver: false,
  },
}
const eventOf = (order) => (Object.hasOwn(notices, order.notifyEvent) ? order.notifyEvent : 'accepted')

// Each reservation has a unique token even when redispatch restarts the event counter.
async function deliver(cloud, db, id) {
  const job = await transact(db, async (repo, now) => {
    const order = await repo.read('orders', id)
    if (!order?.notifyPending || order.notifyAt > now) return null
    const event = eventOf(order)
    const notice = notices[event]
    if (
      !notice.live(order) ||
      !order.passengerOpenid ||
      order.notifyAttempts >= maxAttempts ||
      !(now - notice.since(order) < maxAgeMs)
    ) {
      await repo.update('orders', id, { notifyPending: false })
      return null
    }
    const driver = order.driverId ? await repo.read('drivers', order.driverId) : null
    if (notice.driver && driver?.activeOrderId !== id) {
      await repo.update('orders', id, { notifyPending: false })
      return null
    }
    const attempt = order.notifyAttempts + 1
    const token = randomUUID()
    await repo.update('orders', id, { notifyAt: now + leaseMs, notifyAttempts: attempt, notifyToken: token })
    return { order, driver, attempt, event, token }
  })
  if (!job) return
  let sent = false
  try {
    await notify(cloud, job.order, job.driver, job.event)
    sent = true
  } finally {
    await transact(db, async (repo, now) => {
      const current = await repo.read('orders', id)
      if (
        !current?.notifyPending ||
        current.notifyAttempts !== job.attempt ||
        current.notifyToken !== job.token ||
        eventOf(current) !== job.event
      )
        return
      const retry =
        !sent &&
        eventOf(current) === job.event &&
        notices[job.event].live(current) &&
        job.attempt < maxAttempts
      await repo.update('orders', id, {
        notifyPending: retry,
        notifyAt: now + job.attempt * 30000,
        notifySent: sent,
      })
    })
  }
}

async function retryNotifications(cloud, db) {
  // Calls that expired in a batch statement queue their 无人接单 notice here.
  if (db.queueClosedNotices && process.env.CLOSED_TEMPLATE_ID)
    await db.queueClosedNotices(Date.now(), maxAgeMs)
  const data = await db.find(
    'orders',
    { notifyPending: true, notifyAt: db.command.lte(Date.now()) },
    { fields: ['_id'], sort: [['notifyAt', 'asc']], limit: 50 },
  )
  let notificationFailures = 0
  for (let i = 0; i < data.length; i += 5) {
    const results = await Promise.allSettled(data.slice(i, i + 5).map((row) => deliver(cloud, db, row._id)))
    notificationFailures += results.filter((result) => result.status === 'rejected').length
  }
  return { notificationsChecked: data.length, notificationFailures }
}
// Only the successful transaction attempt can send. A sweep batches sends across orders.
async function dispatchTransaction(db, cloud, work, batch = undefined) {
  const { result, queued } = await transact(db, async (tx, now) => {
    const queued = new Map()
    function queueDriverAlert(id, assignment = undefined) {
      if (assignment || !queued.has(id)) queued.set(id, assignment)
    }
    const result = await work({ ...tx, queueDriverAlert }, now)
    return { result, queued }
  })
  const sends = batch || []
  for (const [id, assignment] of queued) {
    sends.push(
      alertDrivers(cloud, db, id, assignment).catch(() => {
        console.warn(JSON.stringify({ event: 'driver.alert.failed', order: id }))
      }),
    )
  }
  if (!batch || sends.length >= 5) await Promise.all(sends.splice(0))
  return result
}
async function alertDrivers(cloud, db, id, assignment = undefined) {
  const templateId = process.env.DRIVER_TEMPLATE_ID
  const key = process.env.DRIVER_TEMPLATE_FIELD
  if (!cloud || !templateId || !key) return
  const recipients = await db.claimAlerts(id, Date.now(), assignment)
  const sends = Promise.allSettled(
    recipients.map(async ({ recipient }) => {
      await cloud.openapi.subscribeMessage.send({
        touser: recipient,
        templateId,
        page: 'pages/driver/index',
        data: { [key]: { value: '附近有叫车，请停车后查看' } },
      })
    }),
  )
  // Booking is already committed. Limit the time the passenger waits on the external sender.
  let timer
  try {
    const results = await Promise.race([
      sends,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('driver notification timeout')), 1800)
      }),
    ])
    if (results.length)
      console.info(
        JSON.stringify({
          event: 'driver.alerts',
          order: id,
          attempted: results.length,
          failed: results.filter((r) => r.status === 'rejected').length,
        }),
      )
  } finally {
    clearTimeout(timer)
  }
}
// Timer: calls staff assigned or requeued while the passenger's app was closed.
async function alertWaiting(cloud, db) {
  if (!cloud || !process.env.DRIVER_TEMPLATE_ID || !process.env.DRIVER_TEMPLATE_FIELD) return
  const due = await db.find(
    'orders',
    { status: 'pending', alertsChecked: false, expiresAt: db.command.gt(Date.now()) },
    { fields: ['_id'], sort: [['createdAt', 'asc']], limit: 50 },
  )
  for (let i = 0; i < due.length; i += 5)
    await Promise.allSettled(due.slice(i, i + 5).map((row) => alertDrivers(cloud, db, row._id)))
}
module.exports = { deliver, retryNotifications, alertDrivers, alertWaiting, dispatchTransaction }
