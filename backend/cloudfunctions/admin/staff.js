// @ts-check
// Staff accounts, configurable roles and login history (账号与角色).
const { requireValue, value, hashPassword, issue } = require('./policy')
const { sections, builtin, roleOf, actionsFor } = require('./operations')

const lockAfter = 5
const lockMs = 15 * 60000
const page = 20

/** Login with lockout after repeated failures. Every attempt is recorded in adminLogins. */
async function login(db, input, now) {
  const username = value(input.username, 60)
  const admin = (await db.find('admins', { username }, { limit: 1 }))[0]
  const record = (ok) =>
    db.insert('adminLogins', { username, adminId: admin?._id || null, ok, createdAt: now })
  requireValue(!(admin?.lockedUntil > now), '登录失败次数过多，请 15 分钟后再试')
  let token
  try {
    token = await issue(admin, input.password)
  } catch (error) {
    await record(false)
    if (admin) {
      const failed = (admin.failedLogins || 0) + 1
      await db.update('admins', admin._id, {
        failedLogins: failed >= lockAfter ? 0 : failed,
        lockedUntil: failed >= lockAfter ? now + lockMs : null,
      })
    }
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
      limit: page,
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
    more: rows.length === page,
  }
}

async function logins(db, { offset = 0 }) {
  requireValue(Number.isSafeInteger(offset) && offset >= 0)
  const rows = await db.find(
    'adminLogins',
    {},
    {
      sort: [
        ['createdAt', 'desc'],
        ['_id', 'desc'],
      ],
      limit: page,
      offset,
    },
  )
  return { items: rows, more: rows.length === page }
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

/** Create an account, or change the role or status of one. Never edits the caller's own role. */
async function saveStaff(tx, input, admin) {
  const now = Date.now()
  const role = value(input.staffRole, 32)
  requireValue(Object.hasOwn(builtin, role) || (await tx.read('staffRoles', role)), '角色不存在')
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
  const patch = { staffRole: role, status: input.status }
  // Disabling or changing the role ends the account's current sessions.
  if (input.status !== (target.status || 'active') || role !== target.staffRole)
    patch.sessionVersion = (target.sessionVersion ?? 0) + 1
  await tx.update('admins', id, patch)
  return target.username + ' → ' + role + ' / ' + (input.status === 'active' ? '启用' : '停用')
}

async function resetPassword(tx, input, admin) {
  const id = value(input.id, 100)
  requireValue(id !== admin._id, '请在右上角修改自己的密码')
  const target = await tx.read('admins', id)
  requireValue(target, '账号不存在')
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

async function saveRole(tx, input) {
  const id = value(input.id, 31)
  requireValue(/^[a-z][a-z0-9_-]{1,30}$/.test(id), '角色编号为小写字母开头的 2 至 31 位字母、数字')
  const name = value(input.name, 20)
  requireValue(
    Array.isArray(input.permissions) && input.permissions.every((p) => sections.includes(p)),
    '权限无效',
  )
  requireValue(Array.isArray(input.scope) && input.scope.length <= 50, '数据范围无效')
  const scope = input.scope.map((s) => value(s, 100))
  for (const area of scope) requireValue(await tx.read('areas', area), '区域不存在')
  const existing = await tx.read('staffRoles', id)
  const permissions = [...new Set(input.permissions)]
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

async function removeRole(tx, input) {
  const id = value(input.id, 31)
  const row = await tx.read('staffRoles', id)
  requireValue(row && !row.builtin && !Object.hasOwn(builtin, id), '内置角色不能删除')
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
