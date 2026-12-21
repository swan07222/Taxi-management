// @ts-check
const { mask } = require('./policy')

// Staff roles hold console sections, not actions. Each action belongs to one section, so a role
// configured in 账号与角色 grants every action of the sections it lists.
const sectionOf = {
  dashboard: 'dashboard',
  dispatch: 'dispatch',
  pendingCount: 'applications',
  applications: 'applications',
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
  saveAnnouncement: 'announcements',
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
  const row = await db.read('staffRoles', name)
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
const redact = (s) => s?.replace(/1\d{10}/g, mask)
module.exports = { authorize, roleOf, actionsFor, sectionOf, sections, builtin, redact, deny }
