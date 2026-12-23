// @ts-check
// Handing a call back, who is at fault for a cancellation, and the counters and alerts it leaves.
const { cell } = require('../shared/dispatch')
const { dayStart } = require('../shared/contracts')
const { cancelFault } = require('../shared/quality')
const { risk } = require('../shared/areas')
const { waitAgain } = require('../shared/records.cjs')
const { bookingSettings, result } = require('../core/model')
const { rulesFor } = require('../core/config')
const { bumpDriver, raise } = require('../core/scores')
const { ruleOf } = require('./trips')
const { assignNext } = require('./assign')

const CANCEL_WINDOW = 30 * 60000
// A call handed back by its driver is offered again at most this often.
const MAX_REDISPATCHES = 2

// The driver hands the call back before boarding (车辆故障, 道路无法通行): the passenger keeps the
// booking, a fresh wait starts and the call is offered to other drivers, never this one again.
async function redispatch(repo, o, driverId, reason, now) {
  const settings = await bookingSettings(repo)
  const expiresAt = now + settings.orderTimeoutSeconds * 1000
  const fault = cancelFault({ ...o, cancelBy: 'driver', reason, cancelledAt: now })
  await repo.update('orders', o.id, {
    ...waitAgain(o, driverId, expiresAt, now),
    assignCheckedAt: null,
  })
  await repo.set('offers', o.id, { cell: cell(o.pickup), createdAt: now, expiresAt })
  await repo.set('declines', o.id + ':' + driverId, {
    orderId: o.id,
    driverId,
    reason,
    assigned: false,
    redispatch: true,
    createdAt: now,
  })
  await repo.update('drivers', driverId, { activeOrderId: '' })
  if (await repo.read('driverPresence', driverId))
    await repo.update('driverPresence', driverId, { activeOrderId: '' })
  await driverCancelled(repo, { ...o, driverId }, fault, now)
  const next = { ...o, status: 'pending', driverId: '', expiresAt, assignTried: [driverId] }
  const { dispatch } = await rulesFor(repo, settings, o)
  if (dispatch.mode === 'assign') await assignNext(repo, next, settings, dispatch, now, driverId)
  return { ...result(next), redispatched: true }
}
// 无法联系乘客 needs the free waiting time of the fare rule that priced the trip.
async function faultOf(repo, order) {
  if (order.cancelBy !== 'driver' || order.reason !== '无法联系乘客') return cancelFault(order)
  const rule =
    ruleOf(order, null) || (await rulesFor(repo, await repo.read('settings', 'default'), order)).fare
  return cancelFault(order, rule?.freeWaitMinutes)
}
// Only cancellations the driver is responsible for lower the score, but every driver
// cancellation, handed back or not, counts toward the daily frequent-cancel alert.
// 乘客要求取消 cannot be verified: a driver who gives it twice in a day is flagged for staff.
async function driverCancelled(repo, order, fault, now, reason = '') {
  let today = 0
  let claimed = 0
  await bumpDriver(
    repo,
    order.driverId,
    (s) => {
      if (fault === 'driver') s.cancels = [...s.cancels, now].slice(-100)
      s.driverCancels = [...s.driverCancels, now].slice(-100)
      today = s.driverCancels.filter((t) => t >= dayStart(now)).length
      if (reason === '乘客要求取消') {
        s.passengerAsked = [...s.passengerAsked.filter((t) => t >= dayStart(now)), now].slice(-20)
        claimed = s.passengerAsked.length
      }
    },
    now,
  )
  if (today === risk.driverCancelsPerDay)
    await raise(repo, {
      kind: 'frequentCancel',
      orderId: order.id,
      driverId: order.driverId,
      areaId: order.areaId,
      detail: '司机今日已取消 ' + today + ' 单',
      createdAt: now,
    })
  if (claimed === 2)
    await raise(repo, {
      kind: 'frequentCancel',
      orderId: order.id,
      driverId: order.driverId,
      areaId: order.areaId,
      passengerOpenid: order.passenger,
      detail: '司机今日第 2 次以“乘客要求取消”取消订单，请核实',
      createdAt: now,
    })
}
module.exports = { CANCEL_WINDOW, MAX_REDISPATCHES, redispatch, faultOf, driverCancelled }
