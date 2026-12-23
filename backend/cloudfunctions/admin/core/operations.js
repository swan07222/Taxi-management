// @ts-check
const { mask } = require('./policy')

// Staff roles hold console sections, not actions. Each action belongs to one section, so a role
// configured in 账号与角色 grants every action of the sections it lists.
const sectionOf = {
  dashboard: 'dashboard',
  dispatch: 'dispatch',
  applications: 'applications',
  applicantDetail: 'applications',
  reviewDriver: 'applications',
  drivers: 'drivers',
  driverDetail: 'drivers',
  reviewChange: 'drivers',
  driverStatus: 'drivers',
  saveDriver: 'drivers',
  driverRules: 'drivers',
  banDriver: 'drivers',
  faceCheck: 'drivers',
  passengers: 'passengers',
  passengerDetail: 'passengers',
  passengerStatus: 'passengers',
  flagPassenger: 'passengers',
  orders: 'orders',
  orderDetail: 'orders',
  resolvePickup: 'orders',
  judgeFault: 'orders',
  closeTrip: 'orders',
  assignCandidates: 'dispatch',
  assignOrder: 'dispatch',
  extendOrder: 'dispatch',
  requeueOrder: 'dispatch',
  exportOrders: 'export',
  feedback: 'feedback',
  handleFeedback: 'feedback',
  tickets: 'tickets',
  ticketDetail: 'tickets',
  saveTicket: 'tickets',
  assignTicket: 'tickets',
  resolveTicket: 'tickets',
  closeTicket: 'tickets',
  alerts: 'alerts',
  sosContact: 'alerts',
  sosTicket: 'alerts',
  driverAreas: 'drivers',
  orderAreas: 'orders',
  handleAlert: 'alerts',
  rules: 'rules',
  saveRules: 'rules',
  areas: 'areas',
  saveArea: 'areas',
  removeArea: 'areas',
  spots: 'areas',
  saveSpot: 'areas',
  removeSpot: 'areas',
  hotSpots: 'areas',
  announcements: 'announcements',
  announcementAreas: 'announcements',
  saveAnnouncement: 'announcements',
  feedPosts: 'announcements',
  saveFeedPost: 'announcements',
  settings: 'settings',
  saveSettings: 'settings',
  logs: 'logs',
  logins: 'logs',
  staff: 'staff',
  saveStaff: 'staff',
  resetPassword: 'staff',
  roles: 'staff',
  saveRole: 'staff',
  removeRole: 'staff',
  dictionary: 'system',
  saveDictionary: 'system',
  versions: 'system',
  saveVersion: 'system',
  jobs: 'system',
  requestJob: 'system',
  blacklist: 'system',
  saveBlacklist: 'system',
  removeBlacklist: 'system',
}
// Sections a role may hold. 'sensitive' unlocks trip routes, call logs and recordings.
const sections = [
  'dashboard',
  'dispatch',
  'applications',
  'drivers',
  'passengers',
  'orders',
  'export',
  'feedback',
  'tickets',
  'alerts',
  'rules',
  'areas',
  'announcements',
  'settings',
  'logs',
  'staff',
  'system',
  'sensitive',
]
// Same rows as migration 009 seeds; used when the table is missing a built-in role.
const builtin = {
  viewer: ['dashboard'],
  support: ['dashboard', 'feedback', 'orders', 'tickets', 'alerts', 'passengers'],
  operations: [
    'dashboard',
    'feedback',
    'orders',
    'export',
    'tickets',
    'alerts',
    'passengers',
    'drivers',
    'applications',
    'dispatch',
    'rules',
    'areas',
    'announcements',
  ],
  owner: sections,
}
/** @returns {Promise<{ permissions: string[], scope: string[] }>} */
async function roleOf(db, admin) {
  const name = admin?.staffRole
  if (typeof name !== 'string') return { permissions: [], scope: [] }
  // A plain lookup, not a locked read: every request by staff sharing a role would queue on its row.
  const row = (await db.find('staffRoles', { _id: name }, { limit: 1 }))[0]
  if (row && Array.isArray(row.permissions))
    return {
      permissions: row.permissions.filter((p) => sections.includes(p)),
      scope: Array.isArray(row.scope) ? row.scope.filter((s) => typeof s === 'string') : [],
    }
  return { permissions: Object.hasOwn(builtin, name) ? builtin[name] : [], scope: [] }
}
const actionsFor = (permissions) => Object.keys(sectionOf).filter((a) => permissions.includes(sectionOf[a]))
const deny = () => Object.assign(Error('当前账号无权执行此操作'), { safe: true, status: 403 })
/** Loads the role and checks the action. Returns the role so callers can apply its data scope. */
async function authorize(db, admin, action) {
  const role = await roleOf(db, admin)
  if (!Object.hasOwn(sectionOf, action) || !role.permissions.includes(sectionOf[action])) throw deny()
  return role
}
// Masks phone numbers. Record ids and page cursors also hold long digit runs, and an audit entry is
// useless without them, so those are kept whole.
const redact = (s) =>
  s?.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|"createdAt":\d{13}(?!\d)|1\d{10}/gi, (found) =>
    found.length === 11 ? mask(found) : found,
  )

// Data scope. A role limited to some areas sees and changes only records of those areas.
// Records without an area (new applicants, staff tickets without an order) are outside every
// limited scope, the same as the list queries: `areaId IN scope` never matches an empty area.
/** @param {{ scope: string[] }} role */
const limited = (role) => role.scope.length > 0
// Writes that change every area at once. A role limited to some areas may not make them.
const platformWide = new Set([
  'saveRules',
  'saveSettings',
  'saveDictionary',
  'saveVersion',
  'requestJob',
  'saveBlacklist',
  'removeBlacklist',
])
/** @param {{ scope: string[] } | null | undefined} role */
function requireUnlimited(role) {
  if (role && limited(role))
    throw Object.assign(Error('该操作影响全部区域，请使用不限区域的账号'), { safe: true, status: 403 })
}
/** @param {{ scope: string[] } | null | undefined} role @param {string | undefined} areaId */
// Orders, tickets and alerts also carry the key area inside their city.
/** @param {string} [zoneId] */
function inScope(role, areaId, zoneId = '') {
  if (role && limited(role) && !(areaId && (role.scope.includes(areaId) || role.scope.includes(zoneId))))
    throw Object.assign(Error('该记录不在您的数据范围内'), { safe: true, status: 403 })
}
/**
 * Adds the role's area condition to a query on orders, tickets or alerts. Drivers have no key area.
 * @param {any} db @param {{ scope: string[] }} role
 */
function scoped(db, role, query = {}, table = '') {
  if (!role || !limited(role)) return query
  const c = db.command
  const city = { areaId: c.in(role.scope) }
  const area = table === 'drivers' ? city : c.or([city, { zoneId: c.in(role.scope) }])
  return typeof query === 'function' || Object.keys(query).length ? c.and([query, area]) : area
}
module.exports = {
  authorize,
  roleOf,
  actionsFor,
  sections,
  builtin,
  redact,
  inScope,
  scoped,
  limited,
  deny,
  platformWide,
  requireUnlimited,
}
