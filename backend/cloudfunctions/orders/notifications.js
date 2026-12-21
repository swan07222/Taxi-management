const { transact } = require('./repository')
const { notify } = require('./integrations')

const leaseMs = 90000
const maxAgeMs = 300000
const maxAttempts = 3

// Immediate delivery and scheduled recovery use the same reservation. The attempt
// number fences off late replies from a previous worker after its lease expires.
async function deliver(cloud, db, id) {
  const job = await transact(db, async (repo, now) => {
    const order = await repo.read('orders', id)
    if (!order?.notifyPending || order.notifyAt > now) return null
    if (
      !order.subscribed ||
      order.status !== 'accepted' ||
      !order.passengerOpenid ||
      order.notifyAttempts >= maxAttempts ||
      now - order.acceptedAt >= maxAgeMs
    ) {
      await repo.update('orders', id, { notifyPending: false })
      return null
    }
    const driver = await repo.read('drivers', order.driverId)
    if (driver?.activeOrderId !== id) {
      await repo.update('orders', id, { notifyPending: false })
      return null
    }
    const attempt = order.notifyAttempts + 1
    await repo.update('orders', id, { notifyAt: now + leaseMs, notifyAttempts: attempt })
    return { order, driver, attempt }
  })
  if (!job) return
  let sent = false
  try {
    await notify(cloud, job.order, job.driver)
    sent = true
  } finally {
    await transact(db, async (repo, now) => {
      const current = await repo.read('orders', id)
      if (!current?.notifyPending || current.notifyAttempts !== job.attempt) return
      const retry = !sent && current.status === 'accepted' && job.attempt < maxAttempts
      await repo.update('orders', id, {
        notifyPending: retry,
        notifyAt: now + job.attempt * 30000,
        notifySent: sent,
      })
    })
  }
}

async function retryNotifications(cloud, db) {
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
async function alertDrivers(cloud, db, id) {
  const templateId = process.env.DRIVER_TEMPLATE_ID
  const key = process.env.DRIVER_TEMPLATE_FIELD
  if (!templateId || !key) return
  const recipients = await db.claimAlerts(id, Date.now())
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
module.exports = { deliver, retryNotifications, alertDrivers }
