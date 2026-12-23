// Relations, column encodings and row decoding.
const relations = new Set([
  'users',
  'drivers',
  'driverPresence',
  'orders',
  'offers',
  'settings',
  'admins',
  'adminLogs',
  'feedback',
  'smsCodes',
  'smsPhones',
  'smsBudget',
  'rateLimits',
  'declines',
  'driverBlocks',
  'feedPosts',
  'ratings',
  'tickets',
  'alerts',
  'areas',
  'spots',
  'announcements',
  'staffRoles',
  'adminLogins',
  'dictionary',
  'appVersions',
  'blacklist',
  'maintenanceJobs',
  'recordings',
  'recordingBindings',
  'uploads',
  'confirmedUploads',
  'retiredBindings',
  'deletionLog',
])
const links = new Set([
  'driverId',
  'applicationId',
  'activeOrderId',
  'passengerOpenid',
  'boundOpenid',
  'boundTo',
  'openid',
  'assignedTo',
  'areaId',
  'zoneId',
  'orderId',
  'parentId',
  'assignee',
  'handledBy',
  'fromOpenid',
  'adminId',
])
const points = new Set(['location', 'pickup', 'destination'])
// jsonb columns. Arrays of numbers stay native bigint[] columns.
const json = new Set([
  'requests',
  'photos',
  'expiry',
  'tags',
  'changes',
  'fare',
  'route',
  'targets',
  'stats',
  'adjustments',
  'contacts',
  'polygon',
  'dispatch',
  'faceCheck',
  'permissions',
  'scope',
  'items',
  'history',
  'faq',
  'fareRule',
  'subscriptions',
])
function column(name) {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)) throw Error('Invalid column')
  return '"' + name + '"'
}
function table(name) {
  if (!relations.has(name)) throw Error('Unknown relation')
  return (['maintenanceJobs', 'deletionLog'].includes(name) ? 'jdl_control.' : 'jdl.') + column(name)
}
function encode(key, value) {
  if ((links.has(key) || key === 'phone') && value === '') return null
  if (points.has(key) && value) return '(' + value.longitude + ',' + value.latitude + ')'
  if (json.has(key) && value !== undefined && value !== null) return JSON.stringify(value)
  return value
}
function decode(row) {
  if (!row) return null
  for (const [key, value] of Object.entries(row)) {
    if (value === null) {
      if (links.has(key)) row[key] = ''
      else delete row[key]
    } else if (points.has(key)) row[key] = { longitude: value.x, latitude: value.y }
  }
  return row
}
// Configuration and reference tables are read but never locked inside a transaction. Some service
// roles may only SELECT them, and FOR UPDATE needs UPDATE privilege; locking them would also
// serialise every accept in an area on its one areas row.
const unlocked = new Set([
  'settings',
  'areas',
  'spots',
  'announcements',
  'dictionary',
  'appVersions',
  'blacklist',
  'deletionLog',
  // Only added or removed, never updated, so no service role may lock it.
  'driverBlocks',
])
module.exports = { column, table, encode, decode, unlocked }
