// Staff requests: who is asking, what they may open, and which module answers.
const { authenticate, renew, requireSession, requireValue, settingsInput } = require('./core/policy')
const { authorize, roleOf, scoped } = require('./core/operations')
const { log } = require('./core/audit')
const { driverDetail, passengerDetail, orderDetail } = require('./details')
const { list } = require('./lists')
const { mutate, isMutation } = require('./mutations')
const { dispatch } = require('./trips/dispatch')
const { dashboard } = require('./trips/dashboard')
const { assignCandidates } = require('./trips/orderops')
const { sosTicket, sosContact } = require('./trips/sos')
const { areaOptions } = require('./platform/rules')
const risk = require('./trips/risk')
const tickets = require('./trips/tickets')
const staff = require('./people/staff')
const rules = require('./platform/rules')
const content = require('./platform/content')
const system = require('./platform/system')
const blacklist = require('./platform/blacklist')

const readers = {
  driverAreas: areaOptions,
  orderAreas: areaOptions,
  dispatch: (db, input, role) => dispatch(db, Date.now(), input.bounds, role.scope),
  assignCandidates: (db, input, role) => assignCandidates(db, input, role),
  dashboard: (db, _input, role) => dashboard(db, Date.now(), role.scope),
  settings: async (db) => {
    const data = await db.read('settings', 'default')
    return data
      ? settingsInput({ ...data, radiusMeters: Math.min(2500, data.radiusMeters) }, { allowEmptyCity: true })
      : { radiusMeters: 2500, orderTimeoutSeconds: 300, serviceCity: '', announcement: '' }
  },
  staff: (db, input) => staff.staffList(db, input),
  logins: (db, input) => staff.logins(db, input),
  roles: (db) => staff.roles(db),
  tickets: (db, input, role) => tickets.tickets(db, input, role),
  alerts: (db, input, role) => risk.alerts(db, input, role),
  rules: (db) => rules.rules(db),
  areas: (db) => rules.areas(db),
  spots: (db) => rules.spots(db),
  hotSpots: (db, _input, role) => rules.hotSpots(db, Date.now(), role.scope),
  announcementAreas: areaOptions,
  announcements: (db, input) => content.announcements(db, input),
  feedPosts: (db, input, role) => content.feedPosts(db, input, role),
  dictionary: (db) => system.dictionary(db),
  versions: (db, input) => system.versions(db, input),
  jobs: (db, input) => system.jobs(db, input),
  blacklist: (db, input) => blacklist.blacklist(db, input),
}

// Badge counts for the console menu. Each is 0 for a section the role cannot open.
async function pendingCount(db, role, includeIds) {
  const can = (section) => role.permissions.includes(section)
  const open = (kind) => scoped(db, role, { handled: false, ...(kind ? { kind } : {}) })
  const calls =
    includeIds && can('alerts')
      ? await db.find(
          'alerts',
          scoped(db, role, {
            kind: 'sos',
            handled: false,
            responseState: db.command.in(['open', 'escalated']),
          }),
          {
            fields: ['_id', 'responseState', 'respondedAt'],
            sort: [['createdAt', 'desc']],
            limit: 500,
          },
        )
      : undefined
  // The console asks every few seconds: count side by side rather than one after another.
  const [posts, pending, alerts, sos] = await Promise.all([
    // Driver posts waiting for review (公告与动态). Only the current console asks with includeIds.
    includeIds && can('announcements')
      ? content.feedQuery(db, role, { status: 'pending' }).then((query) => db.count('feedPosts', query))
      : undefined,
    can('applications') ? db.count('drivers', scoped(db, role, { status: 'pending' }, 'drivers')) : 0,
    can('alerts') ? db.count('alerts', open()) : 0,
    can('alerts') ? db.count('alerts', open('sos')) : 0,
  ])
  return {
    ...(calls ? { unacknowledged: calls.map((c) => c._id + ':' + (c.respondedAt || 0)) } : {}),
    ...(posts === undefined ? {} : { posts }),
    pending,
    alerts,
    sos,
  }
}

async function handleAdmin(db, auth, input) {
  requireValue(input && typeof input.action === 'string' && !Array.isArray(input))
  const { action, id } = input
  if (action === 'login') return staff.login(db, input, Date.now())
  const session = authenticate(auth)
  if (isMutation(action)) return mutate(db, session, input)
  const admin = await db.read('admins', session.id)
  requireSession(admin, session)
  // An account given a new password must replace it before anything else.
  if (admin.mustChangePassword === true) requireValue(false, '请先修改初始密码')
  if (action === 'renew') return renew(await roleOf(db, admin), admin, session)
  if (action === 'pendingCount') return pendingCount(db, await roleOf(db, admin), input.includeIds === true)
  const role = await authorize(db, admin, action)
  if (Object.hasOwn(readers, action)) return readers[action](db, input, role)
  switch (action) {
    case 'sosTicket':
      return sosTicket(role)
    case 'sosContact':
      return sosContact(db, admin, role, id)
    case 'driverDetail':
    case 'applicantDetail':
      return driverDetail(db, admin, role, id, action)
    case 'passengerDetail':
      return passengerDetail(db, admin, role, id)
    case 'orderDetail':
      return orderDetail(db, admin, role, id)
    case 'ticketDetail': {
      const detail = await tickets.ticketDetail(db, id, role)
      await log(db, admin._id, action, id)
      return detail
    }
    default:
      return list(db, admin._id, input, Date.now(), role.scope)
  }
}
module.exports = { handleAdmin }
