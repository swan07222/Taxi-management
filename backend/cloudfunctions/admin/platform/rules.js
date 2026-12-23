// @ts-check
// Dispatch and fare rules, service areas, pickup points and busy spots (派单规则 / 区域与地图).
const { requireValue, value } = require('../core/policy')
const { inScope, limited } = require('../core/operations')
const { defaultDispatch, dispatchRulesInput, validRing, inside } = require('../shared/areas')
const { defaultHotline } = require('../shared/contracts')
const { defaultFareRule, fareRuleInput } = require('../shared/fare')

async function rules(db) {
  const s = (await db.read('settings', 'default')) || {}
  return {
    dispatch: dispatchRulesInput(s.dispatch) || defaultDispatch,
    fare: fareRuleInput(s.fare) || defaultFareRule,
    hotline: s.hotline || defaultHotline,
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
  // Write only these columns, so a concurrent save from 系统设置 is not overwritten.
  const fields = { dispatch, fare, hotline, faq: faqInput(data.faq ?? []) }
  if (await tx.read('settings', 'default')) await tx.update('settings', 'default', fields)
  else await tx.set('settings', 'default', fields)
  return `${dispatch.mode} ${dispatch.assignSeconds}s / 起步价${fare.base} 里程${fare.perKm} 时长${fare.perMinute}`
}

async function areas(db) {
  const rows = await db.find('areas', {}, { sort: [['createdAt', 'asc']], limit: null })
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
/** @param {any} tx @param {any} input @param {any} _admin @param {{ scope: string[] } | null} role */
async function saveArea(tx, input, _admin, role) {
  const id = input.id ? value(input.id, 100) : ''
  // A limited role edits only its own areas. A new area would fall outside its scope, so only
  // unlimited roles add areas.
  inScope(role, id)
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
  if (id) {
    requireValue(await tx.read('areas', id), '区域不存在')
    await tx.update('areas', id, row)
    return '更新区域 ' + name
  }
  await tx.insert('areas', { ...row, createdAt: Date.now() })
  return '新增区域 ' + name
}
/** @param {any} tx @param {any} input @param {any} _admin @param {{ scope: string[] } | null} role */
async function removeArea(tx, input, _admin, role) {
  const id = value(input.id, 100)
  inScope(role, id)
  // Areas are read without a row lock. This key lock serialises the removal with every write that
  // moves a driver or a staff role into the area (driverRules, reviewDriver, saveRole).
  await tx.advisory('area:' + id)
  const row = await tx.read('areas', id)
  requireValue(row, '区域不存在')
  // A rejected applicant chooses an area again when applying again, and staff cannot move them.
  const rejected = await tx.find(
    'drivers',
    { areaId: id, status: 'rejected' },
    { fields: ['_id'], limit: null },
  )
  for (const { _id } of rejected) {
    const driver = await tx.read('drivers', _id)
    if (driver?.status === 'rejected' && driver.areaId === id) await tx.update('drivers', _id, { areaId: '' })
  }
  // Drivers and staff roles refer to areas by id with no foreign key; keep those links valid.
  requireValue(
    !(await tx.find('drivers', { areaId: id }, { fields: ['_id'], limit: 1 })).length,
    '仍有司机属于该区域，请先调整司机区域',
  )
  const roles = await tx.find('staffRoles', {}, { fields: ['_id', 'scope'], limit: 200 })
  requireValue(
    !roles.some((r) => Array.isArray(r.scope) && r.scope.includes(id)),
    '仍有员工角色限定在该区域，请先调整角色',
  )
  // The FK restricts deletion while any notice targets this area.
  requireValue(
    !(await tx.find('announcements', { areaId: id, active: true }, { fields: ['_id'], limit: 1 })).length,
    '该区域有关联公告，请先撤下公告',
  )
  await tx.retireAnnouncements(id)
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
// A role limited to some areas manages only pickup points inside those areas.
async function requireSpotScope(tx, role, location) {
  if (!role || !limited(role)) return
  for (const id of role.scope) {
    const area = await tx.read('areas', id)
    if (area && validRing(area.polygon) && inside(location, area.polygon)) return
  }
  inScope(role, '')
}
async function saveSpot(tx, input, _admin, role) {
  const name = value(input.name, 30)
  requireValue(['pickup', 'hot'].includes(input.kind), '地点类型无效')
  requireValue(validPoint(input.location), '请在地图上选择位置')
  requireValue(typeof input.enabled === 'boolean')
  const location = { longitude: input.location.longitude, latitude: input.location.latitude }
  const row = { name, kind: input.kind, location, enabled: input.enabled }
  await requireSpotScope(tx, role, location)
  if (input.id) {
    const id = value(input.id, 100)
    const current = await tx.read('spots', id)
    requireValue(current, '地点不存在')
    await requireSpotScope(tx, role, current.location)
    await tx.update('spots', id, row)
    return '更新地点 ' + name
  }
  await tx.insert('spots', { ...row, createdAt: Date.now() })
  return '新增地点 ' + name
}
async function removeSpot(tx, input, _admin, role) {
  const id = value(input.id, 100)
  const row = await tx.read('spots', id)
  requireValue(row, '地点不存在')
  await requireSpotScope(tx, role, row.location)
  await tx.remove('spots', id)
  return '删除地点 ' + row.name
}

const cell = 0.005
/** Pickups of the last seven days counted on a grid of about 500 m. The busiest cells first. */
/** @param {string[]} [scope] area ids of a limited staff role; empty means every area */
async function hotSpots(db, now, scope = []) {
  return db.hotSpots(now - 7 * 86400000, scope, cell)
}

// Dropdowns never need polygons or pricing. Apply the role's scope before loading area records.
async function areaOptions(db, { action }, role) {
  const global = !role.scope.length
  const query = global ? {} : { _id: db.command.in(role.scope) }
  const namesOnly = action === 'announcementAreas'
  const rows = await db.find('areas', query, {
    fields: namesOnly ? ['_id', 'name'] : ['_id', 'name', 'kind', 'enabled'],
    sort: [['createdAt', 'asc']],
    limit: null,
  })
  return {
    global,
    items: rows.map(({ _id, name, kind, enabled }) =>
      namesOnly ? { _id, name } : { _id, name, kind, enabled },
    ),
  }
}

module.exports = {
  areaOptions,
  rules,
  saveRules,
  areas,
  saveArea,
  removeArea,
  spots,
  saveSpot,
  removeSpot,
  hotSpots,
}
