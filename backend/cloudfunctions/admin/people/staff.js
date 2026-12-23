// @ts-check
// Staff accounts, configurable roles and login history (账号与角色).
const { requireValue, value, hashPassword, issue } = require('../core/policy')
const { sections, builtin, roleOf, actionsFor, deny } = require('../core/operations')

const lockAfter = 5
const lockMs = 15 * 60000
const { pageOf, pageSize } = require('../core/pagination')

/**
 * Counts this attempt against the account under its row lock before the password is compared,
 * so parallel guesses cannot all read the same count: the attempt that reaches the limit locks
 * the account and later ones are refused. Returns the account as it was before this attempt.
 */
async function reserveAttempt(db, id, now) {
  return db.runTransaction(async (tx) => {
    const row = await tx.read('admins', id)
    if (!row || row.lockedUntil > now) return row
    const failed = (row.failedLogins || 0) + 1
    await tx.update(
      'admins',
      id,
      failed >= lockAfter ? { failedLogins: 0, lockedUntil: now + lockMs } : { failedLogins: failed },
    )
    return row
  })
}

/** Login with lockout after repeated failures. Every attempt is recorded in adminLogins. */
async function login(db, input, now) {
  const username = value(input.username, 60)
  const found = (await db.find('admins', { username }, { limit: 1, fields: ['_id'] }))[0]
  const admin = found ? await reserveAttempt(db, found._id, now) : null
  // An unknown name may be a password typed into the wrong box, so it is not stored.
  const record = (ok) =>
    db.insert('adminLogins', {
      username: admin ? admin.username : '（未知账号）',
      adminId: admin?._id || null,
      ok,
      createdAt: now,
    })
  requireValue(!(admin?.lockedUntil > now), '登录失败次数过多，请 15 分钟后再试')
  let token
  try {
    token = await issue(admin, input.password)
  } catch (error) {
    await record(false)
    throw error
  }
  await record(true)
  await db.update('admins', admin._id, { failedLogins: 0, lockedUntil: null, lastLoginAt: now })
  const role = await roleOf(db, admin)
  return {
    token,
    permissions: [...role.permissions, ...actionsFor(role.permissions)],
    mustChangePassword: admin.mustChangePassword === true,
    username: admin.username,
  }
}

async function staffList(db, { offset = 0 }) {
  requireValue(Number.isSafeInteger(offset) && offset >= 0)
  const rows = await db.find(
    'admins',
    {},
    {
      fields: ['_id', 'username', 'staffRole', 'status', 'createdAt', 'lastLoginAt', 'lockedUntil'],
      sort: [['username', 'asc']],
      limit: pageSize,
      offset,
    },
  )
  const now = Date.now()
  return {
    items: rows.map((r) => ({
      _id: r._id,
      username: r.username,
      staffRole: r.staffRole,
      status: r.status || 'active',
      createdAt: r.createdAt || '',
      lastLoginAt: r.lastLoginAt || '',
      locked: r.lockedUntil > now,
    })),
    more: rows.length === pageSize,
  }
}

function logins(db, { offset = 0 }) {
  return pageOf(db, 'adminLogins', {}, { offset })
}

async function roles(db) {
  const rows = await db.find('staffRoles', {}, { sort: [['_id', 'asc']], limit: 100 })
  // A database without the table rows still lists the built-in roles.
  const known = new Set(rows.map((r) => r._id))
  const missing = Object.keys(builtin)
    .filter((id) => !known.has(id))
    .map((id) => ({ _id: id, name: id, permissions: builtin[id], scope: [], builtin: true }))
  return { items: [...rows, ...missing], sections }
}

const usernamePattern = /^[a-zA-Z][a-zA-Z0-9_.-]{2,30}$/

// Sections only an owner may hand out: account management and trip routes, calls and recordings.
const ownerOnly = ['staff', 'sensitive']
const isOwner = (admin) => admin.staffRole === 'owner'
/**
 * Owners may grant and change anything. Anyone else with 账号与角色 may grant only sections and
 * areas they hold themselves, never the owner role or an owner-only section, and may not change
 * accounts or roles that hold more than that.
 * @param {any} admin the caller @param {{ permissions: string[], scope: string[] }} mine
 * @param {string} name role name @param {{ permissions: string[], scope: string[] }} grant
 */
function requireWithin(admin, mine, name, grant) {
  if (isOwner(admin)) return
  const sectionsHeld = grant.permissions.every((p) => mine.permissions.includes(p) && !ownerOnly.includes(p))
  const areasHeld =
    !mine.scope.length || (grant.scope.length > 0 && grant.scope.every((a) => mine.scope.includes(a)))
  if (name === 'owner' || !sectionsHeld || !areasHeld) throw deny()
}
const grantOf = (tx, name) => roleOf(tx, { staffRole: name })
const active = (row) => (row.status ?? 'active') === 'active'

/** Refuses to leave the console without an active owner. Locks the other owners while counting. */
async function requireAnotherOwner(tx, id) {
  const owners = await tx.find('admins', { staffRole: 'owner' }, { fields: ['_id'], limit: 100 })
  for (const { _id } of owners) {
    if (_id === id) continue
    const row = await tx.read('admins', _id)
    if (row && row.staffRole === 'owner' && active(row)) return
  }
  requireValue(false, '至少保留一个启用的管理员账号')
}

/** Create an account, or change the role or status of one. Never edits the caller's own role. */
async function saveStaff(tx, input, admin, mine) {
  const now = Date.now()
  const role = value(input.staffRole, 32)
  requireValue(Object.hasOwn(builtin, role) || (await tx.read('staffRoles', role)), '角色不存在')
  requireWithin(admin, mine, role, await grantOf(tx, role))
  if (!input.id) {
    const username = value(input.username, 31)
    requireValue(usernamePattern.test(username), '账号为 3 至 31 位字母、数字或 ._-，以字母开头')
    const taken = await tx.find('admins', { username }, { limit: 1, fields: ['_id'] })
    requireValue(!taken.length, '账号已存在')
    await tx.insert('admins', {
      username,
      passwordHash: await hashPassword(input.password),
      staffRole: role,
      status: 'active',
      sessionVersion: 0,
      canResolveOrders: false,
      createdAt: now,
      failedLogins: 0,
      mustChangePassword: true,
    })
    return '新增账号 ' + username + ' / ' + role
  }
  const id = value(input.id, 100)
  requireValue(id !== admin._id, '不能修改自己的角色或状态')
  const target = await tx.read('admins', id)
  requireValue(target, '账号不存在')
  requireValue(['active', 'disabled'].includes(input.status), '状态无效')
  requireWithin(admin, mine, target.staffRole, await grantOf(tx, target.staffRole))
  if (target.staffRole === 'owner' && active(target) && (role !== 'owner' || input.status !== 'active'))
    await requireAnotherOwner(tx, id)
  const patch = { staffRole: role, status: input.status }
  // Disabling or changing the role ends the account's current sessions.
  if (input.status !== (target.status || 'active') || role !== target.staffRole)
    patch.sessionVersion = (target.sessionVersion ?? 0) + 1
  await tx.update('admins', id, patch)
  return target.username + ' → ' + role + ' / ' + (input.status === 'active' ? '启用' : '停用')
}

async function resetPassword(tx, input, admin, mine) {
  const id = value(input.id, 100)
  requireValue(id !== admin._id, '请在右上角修改自己的密码')
  const target = await tx.read('admins', id)
  requireValue(target, '账号不存在')
  requireWithin(admin, mine, target.staffRole, await grantOf(tx, target.staffRole))
  // Whoever sets the password can sign in as the account, so it must not hold more than the caller.
  if (target.canResolveOrders && !admin.canResolveOrders && !isOwner(admin)) throw deny()
  await tx.update('admins', id, {
    passwordHash: await hashPassword(input.password),
    sessionVersion: (target.sessionVersion ?? 0) + 1,
    mustChangePassword: true,
    failedLogins: 0,
    lockedUntil: null,
  })
  return '重置密码 ' + target.username
}

/** Any signed-in account changes its own password; it needs the current one. */
async function changePassword(tx, input, admin) {
  await issue(admin, input.current)
  requireValue(input.current !== input.password, '新密码不能与当前密码相同')
  await tx.update('admins', admin._id, {
    passwordHash: await hashPassword(input.password),
    mustChangePassword: false,
    sessionVersion: (admin.sessionVersion ?? 0) + 1,
  })
  return '修改本人密码'
}

async function saveRole(tx, input, admin, mine) {
  const id = value(input.id, 31)
  requireValue(/^[a-z][a-z0-9_-]{1,30}$/.test(id), '角色编号为小写字母开头的 2 至 31 位字母、数字')
  const name = value(input.name, 20)
  requireValue(
    Array.isArray(input.permissions) && input.permissions.every((p) => sections.includes(p)),
    '权限无效',
  )
  requireValue(Array.isArray(input.scope) && input.scope.length <= 50, '数据范围无效')
  const scope = input.scope.map((s) => value(s, 100))
  for (const area of scope) {
    await tx.advisory('area:' + area)
    requireValue(await tx.read('areas', area), '区域不存在')
  }
  const existing = await tx.read('staffRoles', id)
  // A new role must not silently replace one that people already hold.
  requireValue(!input.create || !(existing || Object.hasOwn(builtin, id)), '角色编号已存在')
  const permissions = [...new Set(input.permissions)]
  // Both what the role holds now and what it would hold must be within the caller's own.
  if (existing || Object.hasOwn(builtin, id)) requireWithin(admin, mine, id, await grantOf(tx, id))
  requireWithin(admin, mine, id, { permissions, scope })
  if (id === 'owner') requireValue(permissions.includes('staff'), '管理员角色必须保留账号管理权限')
  await tx.set('staffRoles', id, {
    name,
    permissions,
    scope,
    builtin: existing?.builtin ?? Object.hasOwn(builtin, id),
    createdAt: existing?.createdAt ?? Date.now(),
  })
  return name + '：' + permissions.join(',') + (scope.length ? ' / 区域 ' + scope.join(',') : '')
}

async function removeRole(tx, input, admin, mine) {
  const id = value(input.id, 31)
  const row = await tx.read('staffRoles', id)
  requireValue(row && !row.builtin && !Object.hasOwn(builtin, id), '内置角色不能删除')
  requireWithin(admin, mine, id, await grantOf(tx, id))
  const used = await tx.find('admins', { staffRole: id }, { limit: 1, fields: ['_id'] })
  requireValue(!used.length, '仍有账号使用该角色')
  await tx.remove('staffRoles', id)
  return '删除角色 ' + id
}

module.exports = {
  login,
  staffList,
  logins,
  roles,
  saveStaff,
  resetPassword,
  changePassword,
  saveRole,
  removeRole,
}
