// @ts-check
// Tickets (工单): complaints, appeals, disputes and fare objections, from creation to closing.
const { pageOf } = require('../core/pagination')
const { requireValue, value, mask } = require('../core/policy')
const { redact, inScope, scoped, limited } = require('../core/operations')
const { bumpDriver, bumpPassenger } = require('../core/counters')
const { currentScore } = require('../shared/quality')

const kinds = ['complaint', 'appeal', 'dispute', 'fare', 'feedback']
const statuses = ['open', 'assigned', 'resolved', 'closed']
const faults = ['driver', 'passenger', 'platform', 'none']
const step = (adminId, action, note = '') => ({ at: Date.now(), by: adminId, action, note })

/**
 * @param {any} db @param {{ filter?: Record<string, any>, offset?: number, before?: {id:string,createdAt:number} }} input
 * @param {{ scope: string[] } | null} [role]
 */
async function tickets(db, { filter = {}, offset = 0, before }, role = null) {
  requireValue(filter && typeof filter === 'object')
  /** @type {Record<string, any>} */
  const query = {}
  if (filter.status) {
    requireValue(statuses.includes(filter.status))
    query.status = filter.status
  }
  if (filter.kind) {
    requireValue(kinds.includes(filter.kind))
    query.kind = filter.kind
  }
  if (filter.driverId) query.driverId = value(filter.driverId, 100)
  if (filter.passengerId) query.passengerOpenid = value(filter.passengerId, 100)
  const { items: rows, more } = await pageOf(db, 'tickets', scoped(db, role, query), {
    offset,
    before,
    fields: [
      '_id',
      'createdAt',
      'kind',
      'fromRole',
      'category',
      'content',
      'orderId',
      'driverId',
      'status',
      'assignee',
      'fault',
    ],
  })
  return {
    items: rows.map((r) => ({
      _id: r._id,
      createdAt: r.createdAt,
      kind: r.kind,
      fromRole: r.fromRole,
      category: r.category,
      content: redact(r.content),
      orderId: r.orderId || '',
      driverId: r.driverId || '',
      status: r.status,
      assignee: r.assignee || '',
      fault: r.fault || '',
    })),
    more,
  }
}

/** @param {any} db @param {string} id @param {{ scope: string[] } | null} [role] */
async function ticketDetail(db, id, role = null) {
  const row = await db.read('tickets', value(id, 100))
  requireValue(row, '工单不存在')
  inScope(role, row.areaId, row.zoneId)
  const order = row.orderId ? await db.read('orders', row.orderId) : null
  const driver = row.driverId ? await db.read('drivers', row.driverId) : null
  const parent = row.parentId ? await db.read('tickets', row.parentId) : null
  const appeals =
    row.kind === 'complaint' ? await db.find('tickets', { parentId: row._id }, { limit: 1 }) : []
  // Listed fields only: the row also holds the passenger's and reporter's WeChat openids.
  return {
    _id: row._id,
    kind: row.kind,
    fromRole: row.fromRole,
    category: row.category,
    status: row.status,
    orderId: row.orderId || '',
    driverId: row.driverId || '',
    parentId: row.parentId || '',
    areaId: row.areaId || '',
    assignee: row.assignee || '',
    fault: row.fault || '',
    compensation: row.compensation || 0,
    deduction: row.deduction || 0,
    resolution: redact(row.resolution) || '',
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt || 0,
    content: redact(row.content),
    history: (row.history || []).map((h) => ({ ...h, note: redact(h.note) })),
    order: order
      ? {
          _id: order._id,
          status: order.status,
          pickupAddress: order.pickupAddress,
          destinationAddress: order.destinationAddress,
          createdAt: order.createdAt,
          passengerPhone: mask(order.passengerPhone),
          fare: order.fare?.total ?? null,
          fault: order.fault || '',
        }
      : null,
    driver: driver
      ? { _id: driver._id, name: driver.name, plate: driver.plate, score: currentScore(driver, Date.now()) }
      : null,
    parent: parent
      ? {
          _id: parent._id,
          category: parent.category,
          content: redact(parent.content),
          fault: parent.fault,
          deduction: parent.deduction,
        }
      : null,
    appeal: appeals[0] ? { _id: appeals[0]._id, status: appeals[0].status } : null,
  }
}

/** Staff open a ticket, for example from a phone call, optionally tied to an order. */
async function saveTicket(tx, input, admin, role) {
  requireValue(['complaint', 'dispute', 'fare', 'feedback'].includes(input.kind), '工单类型无效')
  const category = value(input.category, 20)
  const content = value(input.content, 500)
  let order = null
  if (input.orderId) {
    order = await tx.read('orders', value(input.orderId, 100))
    requireValue(order, '订单不存在')
  }
  // A ticket takes its order's area. Without an order it has none, which a limited role could
  // not see afterwards, so such a role must name an order of its own areas.
  if (role && limited(role)) requireValue(order, '请填写所属订单编号')
  if (order) inScope(role, order.areaId, order.zoneId)
  const now = Date.now()
  await tx.insert('tickets', {
    kind: input.kind,
    orderId: order?._id || '',
    fromRole: 'staff',
    fromOpenid: '',
    driverId: order?.driverId || '',
    passengerOpenid: order?.passengerOpenid || '',
    areaId: order?.areaId || '',
    category,
    content,
    status: 'assigned',
    assignee: admin._id,
    compensation: 0,
    deduction: 0,
    history: [step(admin._id, '创建')],
    createdAt: now,
  })
  return '新建工单：' + category
}

async function open(tx, id, role) {
  const row = await tx.read('tickets', value(id, 100))
  requireValue(row && ['open', 'assigned'].includes(row.status), '工单不存在或已处理')
  inScope(role, row.areaId, row.zoneId)
  return row
}

async function assignTicket(tx, input, admin, role) {
  const row = await open(tx, input.id, role)
  const assignee = input.assignee ? value(input.assignee, 100) : admin._id
  const target = await tx.read('admins', assignee)
  requireValue(target && (target.status ?? 'active') === 'active', '处理人不存在或已停用')
  await tx.update('tickets', row._id, {
    status: 'assigned',
    assignee,
    history: [...(row.history || []), step(admin._id, '分派', target.username)],
  })
  return '分派给 ' + target.username
}

/**
 * Close a ticket with a judgment. Upheld complaints against a driver deduct service points;
 * against a passenger they count towards the flag. An appeal either stands (nothing changes) or
 * overturns the original complaint, which returns the points.
 */
async function resolveTicket(tx, input, admin, role) {
  const row = await open(tx, input.id, role)
  const resolution = value(input.resolution, 200)
  const now = Date.now()
  const history = [...(row.history || []), step(admin._id, '处理完成', resolution)]
  if (row.kind === 'appeal') {
    requireValue(typeof input.overturn === 'boolean', '请选择申诉结果')
    const parent = row.parentId ? await tx.read('tickets', row.parentId) : null
    requireValue(parent, '原投诉不存在')
    if (input.overturn) {
      await bumpDriver(
        tx,
        parent.driverId,
        (s) => (s.deductions = Math.max(0, s.deductions - (parent.deduction || 0))),
        now,
      )
      await tx.update('tickets', parent._id, {
        fault: 'none',
        deduction: 0,
        resolution: (parent.resolution || '') + '（申诉成立，已撤销）',
        history: [...(parent.history || []), step(admin._id, '申诉成立', resolution)],
      })
    }
    await tx.update('tickets', row._id, {
      status: 'resolved',
      fault: input.overturn ? 'none' : 'driver',
      resolution,
      resolvedAt: now,
      assignee: row.assignee || admin._id,
      history,
    })
    return (input.overturn ? '申诉成立：' : '维持原判：') + resolution
  }
  requireValue(faults.includes(input.fault), '请判定责任方')
  const compensation = input.compensation ?? 0
  const deduction = input.deduction ?? 0
  requireValue(
    Number.isSafeInteger(compensation) && compensation >= 0 && compensation <= 100000,
    '补偿金额为 0 至 1000 元',
  )
  requireValue(Number.isSafeInteger(deduction) && deduction >= 0 && deduction <= 20, '扣分为 0 至 20 分')
  requireValue(input.fault === 'driver' || deduction === 0, '只有司机责任可以扣分')
  if (input.fault === 'driver' && deduction)
    await bumpDriver(tx, row.driverId, (s) => (s.deductions += deduction), now)
  if (input.fault === 'passenger' && row.kind === 'complaint')
    await bumpPassenger(tx, row.passengerOpenid, (s) => s.complaints++)
  await tx.update('tickets', row._id, {
    status: 'resolved',
    fault: input.fault,
    compensation,
    deduction,
    resolution,
    resolvedAt: now,
    assignee: row.assignee || admin._id,
    history,
  })
  return `${input.fault} / 补偿${compensation}分 / 扣${deduction}分：${resolution}`
}

async function closeTicket(tx, input, admin, role) {
  const row = await tx.read('tickets', value(input.id, 100))
  requireValue(row && row.status !== 'closed', '工单不存在或已关闭')
  inScope(role, row.areaId, row.zoneId)
  const note = value(input.note, 100)
  await tx.update('tickets', row._id, {
    status: 'closed',
    resolvedAt: row.resolvedAt || Date.now(),
    history: [...(row.history || []), step(admin._id, '关闭', note)],
  })
  return '关闭工单：' + note
}

module.exports = { tickets, ticketDetail, saveTicket, assignTicket, resolveTicket, closeTicket }
