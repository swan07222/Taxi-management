// @ts-check
// Dispatch and fare rules, service areas, pickup points and busy spots (派单规则 / 区域与地图).
const { requireValue, value } = require('./policy')
const { defaultDispatch, dispatchRulesInput, validRing } = require('./areas')
const { defaultFareRule, fareRuleInput } = require('./fare')

async function rules(db) {
  const s = (await db.read('settings', 'default')) || {}
  return {
    dispatch: dispatchRulesInput(s.dispatch) || defaultDispatch,
    fare: fareRuleInput(s.fare) || defaultFareRule,
    hotline: s.hotline || '',
    faq: Array.isArray(s.faq) ? s.faq : [],
  }
}
function faqInput(list) {
  requireValue(Array.isArray(list) && list.length <= 20, '常见问题最多 20 条')
  return list.map((item) => ({ q: value(item?.q, 60), a: value(item?.a, 300) }))
}
async function saveRules(tx, { data }) {
  requireValue(data && typeof data === 'object')
  const dispatch = dispatchRulesInput(data.dispatch)
  requireValue(dispatch, '派单设置无效：指派等待 5 至 300 秒，权重为 0 至 10')
  const fare = fareRuleInput(data.fare)
  requireValue(fare, '计价规则无效：金额以分为单位，须为整数')
  const hotline = value(data.hotline ?? '', 20, true)
  requireValue(!hotline || /^[\d-]{5,20}$/.test(hotline), '客服电话格式不正确')
  const { _id, ...current } = (await tx.read('settings', 'default')) || {}
  await tx.set('settings', 'default', { ...current, dispatch, fare, hotline, faq: faqInput(data.faq ?? []) })
  return `${dispatch.mode} ${dispatch.assignSeconds}s / 起步价${fare.base} 里程${fare.perKm} 时长${fare.perMinute}`
}

async function areas(db) {
  const rows = await db.find('areas', {}, { sort: [['createdAt', 'asc']], limit: 200 })
  return { items: rows }
}
/** Per-area overrides are partial; only the fields given replace the global rules. */
function overrides(input, keys, check) {
  if (input == null) return null
  requireValue(typeof input === 'object' && !Array.isArray(input))
  const picked = Object.fromEntries(
    Object.entries(input).filter(([k, v]) => keys.includes(k) && v !== '' && v != null),
  )
  if (!Object.keys(picked).length) return null
  requireValue(check(picked), '区域规则无效')
  return picked
}
async function saveArea(tx, input) {
  const name = value(input.name, 30)
  requireValue(['city', 'key', 'blocked'].includes(input.kind), '区域类型无效')
  requireValue(validRing(input.polygon), '请在地图上画出至少 3 个顶点的边界')
  requireValue(typeof input.enabled === 'boolean')
  const fare = overrides(
    input.fare,
    Object.keys(defaultFareRule),
    (f) => !!fareRuleInput({ ...defaultFareRule, ...f }),
  )
  const dispatch = overrides(
    input.dispatch,
    ['mode', 'assignSeconds', 'weights'],
    (d) =>
      !!dispatchRulesInput({
        ...defaultDispatch,
        ...d,
        weights: { ...defaultDispatch.weights, ...(d.weights || {}) },
      }),
  )
  const row = { name, kind: input.kind, polygon: input.polygon, enabled: input.enabled, fare, dispatch }
  if (input.id) {
    const id = value(input.id, 100)
    requireValue(await tx.read('areas', id), '区域不存在')
    await tx.update('areas', id, row)
    return '更新区域 ' + name
  }
  await tx.insert('areas', { ...row, createdAt: Date.now() })
  return '新增区域 ' + name
}
async function removeArea(tx, input) {
  const id = value(input.id, 100)
  const row = await tx.read('areas', id)
  requireValue(row, '区域不存在')
  await tx.remove('areas', id)
  return '删除区域 ' + row.name
}

async function spots(db) {
  const rows = await db.find('spots', {}, { sort: [['createdAt', 'asc']], limit: 300 })
  return { items: rows }
}
const validPoint = (p) =>
  p &&
  Number.isFinite(p.longitude) &&
  Number.isFinite(p.latitude) &&
  Math.abs(p.longitude) <= 180 &&
  Math.abs(p.latitude) <= 90
async function saveSpot(tx, input) {
  const name = value(input.name, 30)
  requireValue(['pickup', 'hot'].includes(input.kind), '地点类型无效')
  requireValue(validPoint(input.location), '请在地图上选择位置')
  requireValue(typeof input.enabled === 'boolean')
  const location = { longitude: input.location.longitude, latitude: input.location.latitude }
  const row = { name, kind: input.kind, location, enabled: input.enabled }
  if (input.id) {
    const id = value(input.id, 100)
    requireValue(await tx.read('spots', id), '地点不存在')
    await tx.update('spots', id, row)
    return '更新地点 ' + name
  }
  await tx.insert('spots', { ...row, createdAt: Date.now() })
  return '新增地点 ' + name
}
async function removeSpot(tx, input) {
  const id = value(input.id, 100)
  const row = await tx.read('spots', id)
  requireValue(row, '地点不存在')
  await tx.remove('spots', id)
  return '删除地点 ' + row.name
}

const cell = 0.005
/** Pickups of the last seven days counted on a grid of about 500 m. The busiest cells first. */
/** @param {string[]} [scope] area ids of a limited staff role; empty means every area */
async function hotSpots(db, now, scope = []) {
  const recent = { createdAt: db.command.gte(now - 7 * 86400000) }
  const rows = await db.find('orders', scope.length ? { ...recent, areaId: db.command.in(scope) } : recent, {
    fields: ['pickup', 'pickupAddress'],
    sort: [['createdAt', 'desc']],
    limit: 5000,
  })
  const cells = new Map()
  for (const { pickup, pickupAddress } of rows) {
    if (!validPoint(pickup)) continue
    const key = Math.round(pickup.longitude / cell) + ':' + Math.round(pickup.latitude / cell)
    const c = cells.get(key) || { count: 0, longitude: 0, latitude: 0, address: pickupAddress || '' }
    c.count++
    c.longitude += pickup.longitude
    c.latitude += pickup.latitude
    cells.set(key, c)
  }
  return {
    items: [...cells.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 30)
      .map((c) => ({
        count: c.count,
        address: c.address,
        longitude: Math.round((c.longitude / c.count) * 1e6) / 1e6,
        latitude: Math.round((c.latitude / c.count) * 1e6) / 1e6,
      })),
    orders: rows.length,
  }
}

module.exports = { rules, saveRules, areas, saveArea, removeArea, spots, saveSpot, removeSpot, hotSpots }
