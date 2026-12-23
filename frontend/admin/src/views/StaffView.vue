<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, type List, type Row } from '../lib/api'
import { display, permissionLabels } from '../lib/columns'
import { confirmTwice } from '../lib/confirm'
import { busy, commit, run } from '../lib/session'
import Pager from '../components/Pager.vue'

// 账号与角色: staff accounts, roles made of console sections plus an optional area scope, and
// the login history.
type Role = { _id: string; name: string; permissions: string[]; scope: string[]; builtin: boolean }
const tab = ref<'accounts' | 'roles' | 'logins'>('accounts')
const accounts = ref<Row[]>([])
const accountsPage = ref(0)
const accountsMore = ref(false)
const roles = ref<Role[]>([])
const sectionList = ref<string[]>([])
const areas = ref<{ _id: string; name: string }[]>([])
const logins = ref<Row[]>([])
const loginsPage = ref(0)
const loginsMore = ref(false)
const failed = reactive({ accounts: false, logins: false, roles: false, areas: false })

async function loadAccounts(page = accountsPage.value) {
  failed.accounts = false
  const list = await api<List>('staff', { offset: page * 20 }).catch((error) => {
    failed.accounts = true
    throw error
  })
  accounts.value = list.items
  accountsMore.value = list.more
  accountsPage.value = page
}
async function loadRoles() {
  failed.roles = false
  const result = await api<{ items: Role[]; sections: string[] }>('roles').catch((error) => {
    failed.roles = true
    throw error
  })
  roles.value = result.items
  sectionList.value = result.sections
}
async function loadLogins(page = 0) {
  failed.logins = false
  const list = await api<List>('logins', { offset: page * 20 }).catch((error) => {
    failed.logins = true
    throw error
  })
  logins.value = list.items
  loginsMore.value = list.more
  loginsPage.value = page
}
onMounted(() =>
  run(async () => {
    await Promise.all([loadAccounts(0), loadRoles(), loadAreas()])
  }),
)
// Area scopes need the area list; staff without that section just see area ids. Never rejects: the role
// form says when the list is missing, because a role saved without areas can see all of them.
async function loadAreas() {
  try {
    areas.value = (await api<{ items: { _id: string; name: string }[] }>('areas')).items
    failed.areas = false
  } catch {
    failed.areas = true
  }
}
function show(next: typeof tab.value) {
  tab.value = next
  if (next === 'logins') void run(() => loadLogins(0), { queue: true })
  if (next === 'roles' && failed.roles) void run(loadRoles, { queue: true })
}
const roleName = (id: unknown) => roles.value.find((r) => r._id === id)?.name || String(id)

const accountDialog = ref<HTMLDialogElement>()
const account = reactive({ id: '', username: '', password: '', staffRole: 'viewer', status: 'active' })
function editAccount(row?: Row) {
  Object.assign(account, {
    id: row?._id || '',
    username: String(row?.username || ''),
    password: '',
    staffRole: String(row?.staffRole || 'viewer'),
    status: String(row?.status || 'active'),
  })
  accountDialog.value?.showModal()
}
async function saveAccount() {
  if (
    account.id &&
    account.status === 'disabled' &&
    !(await confirmTwice(`停用账号 ${account.username}？该账号会立即退出登录。`, { confirmText: '停用' }))
  )
    return
  void commit(async () => {
    await api(
      'saveStaff',
      account.id ? { id: account.id, staffRole: account.staffRole, status: account.status } : account,
    )
    accountDialog.value?.close()
    void MessagePlugin.success(account.id ? '账号已更新' : '账号已创建，首次登录需修改密码')
    await loadAccounts()
  })
}
// A temporary password the account must change at its next login.
const resetDialog = ref<HTMLDialogElement>()
const reset = reactive({ id: '', username: '', password: '', visible: false })
function resetPassword(row: Row) {
  Object.assign(reset, { id: row._id, username: String(row.username), password: '', visible: false })
  resetDialog.value?.showModal()
}
// 14 characters without look-alikes (0/O, 1/l/I), drawn without modulo bias, with a letter and a digit.
function generate() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const limit = 256 - (256 % alphabet.length)
  let password = ''
  while (password.length < 14 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    if (password.length >= 14) password = ''
    for (const byte of crypto.getRandomValues(new Uint8Array(32)))
      if (byte < limit && password.length < 14) password += alphabet[byte % alphabet.length]
  }
  reset.password = password
}
async function copyPassword() {
  try {
    await navigator.clipboard.writeText(reset.password)
    void MessagePlugin.success('已复制，请通过安全渠道告知本人')
  } catch {
    reset.visible = true
    void MessagePlugin.warning('无法访问剪贴板，请手动复制')
  }
}
async function submitReset() {
  const { id, username, password } = reset
  const question = `重置 ${username} 的密码？该账号会立即退出登录，下次登录须修改密码。`
  if (!(await confirmTwice(question, { confirmText: '重置' }))) return
  void commit(async () => {
    await api('resetPassword', { id, password, confirmed: true })
    resetDialog.value?.close()
    void MessagePlugin.success('密码已重置，请通过安全渠道告知本人')
    await loadAccounts()
  })
}

const roleDialog = ref<HTMLDialogElement>()
const role = reactive({
  id: '',
  name: '',
  permissions: [] as string[],
  scope: [] as string[],
  existing: false,
})
function editRole(r?: Role) {
  Object.assign(role, {
    id: r?._id || '',
    name: r?.name || '',
    permissions: [...(r?.permissions || ['dashboard'])],
    scope: [...(r?.scope || [])],
    existing: !!r,
  })
  roleDialog.value?.showModal()
}
function saveRole() {
  if (!role.existing && roles.value.some((r) => r._id === role.id))
    return void MessagePlugin.error('角色编号已存在')
  void run(async () => {
    await api('saveRole', {
      id: role.id,
      name: role.name,
      permissions: role.permissions,
      scope: role.scope,
      create: !role.existing,
    })
    roleDialog.value?.close()
    void MessagePlugin.success('角色已保存，相关账号重新登录后生效')
    await loadRoles()
  })
}
async function removeRole(r: Role) {
  if (!(await confirmTwice(`删除角色「${r.name}」？`, { confirmText: '删除' }))) return
  void commit(async () => {
    await api('removeRole', { id: r._id, confirmed: true })
    await loadRoles()
  })
}
const areaName = (id: string) => areas.value.find((a) => a._id === id)?.name || id
</script>
<template>
  <header>
    <h1>账号与角色</h1>
    <div class="tools">
      <t-button v-if="tab === 'accounts'" :disabled="busy" @click="editAccount()">新增账号</t-button>
      <t-button v-if="tab === 'roles'" :disabled="busy" @click="editRole()">新增角色</t-button>
    </div>
  </header>
  <div class="tabs">
    <button :class="{ selected: tab === 'accounts' }" @click="show('accounts')">后台账号</button>
    <button :class="{ selected: tab === 'roles' }" @click="show('roles')">角色权限</button>
    <button :class="{ selected: tab === 'logins' }" @click="show('logins')">登录记录</button>
  </div>
  <section v-if="tab === 'accounts'" class="card records">
    <table>
      <thead>
        <tr>
          <th>账号</th>
          <th>角色</th>
          <th>状态</th>
          <th>最近登录</th>
          <th>创建时间</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in accounts" :key="row._id">
          <td data-label="账号">
            {{ row.username }}<small v-if="row.locked" class="flag">登录失败过多，暂时锁定</small>
          </td>
          <td data-label="角色">{{ roleName(row.staffRole) }}</td>
          <td data-label="状态">{{ row.status === 'active' ? '正常' : '停用' }}</td>
          <td data-label="最近登录">{{ display(row, 'lastLoginAt') }}</td>
          <td data-label="创建时间">{{ display(row, 'createdAt') }}</td>
          <td class="actions">
            <button :disabled="busy" @click="editAccount(row)">编辑</button>
            <button :disabled="busy" @click="resetPassword(row)">重置密码</button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager
      :page="accountsPage"
      :more="accountsMore"
      :empty="!accounts.length"
      :failed="failed.accounts"
      @go="(p) => run(() => loadAccounts(p))"
    />
  </section>
  <section v-if="tab === 'roles'" class="card records">
    <table>
      <thead>
        <tr>
          <th>角色</th>
          <th>可用功能</th>
          <th>数据范围</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in roles" :key="r._id">
          <td data-label="角色">
            {{ r.name }}<small>{{ r._id }}{{ r.builtin ? ' · 内置' : '' }}</small>
          </td>
          <td data-label="可用功能">{{ r.permissions.map((p) => permissionLabels[p] || p).join('、') }}</td>
          <td data-label="数据范围">{{ r.scope.length ? r.scope.map(areaName).join('、') : '全部区域' }}</td>
          <td class="actions">
            <button :disabled="busy" @click="editRole(r)">编辑</button>
            <button v-if="!r.builtin" class="danger" :disabled="busy" @click="removeRole(r)">删除</button>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="failed.roles && !busy" class="empty">
      加载失败 · <button type="button" @click="run(loadRoles)">重试</button>
    </p>
  </section>
  <section v-if="tab === 'logins'" class="card records">
    <table>
      <thead>
        <tr>
          <th>时间</th>
          <th>账号</th>
          <th>结果</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in logins" :key="row._id">
          <td data-label="时间">{{ display(row, 'createdAt') }}</td>
          <td data-label="账号">{{ row.username }}</td>
          <td data-label="结果" :class="{ flag: !row.ok }">{{ display(row, 'ok') }}</td>
        </tr>
      </tbody>
    </table>
    <Pager
      :page="loginsPage"
      :more="loginsMore"
      :empty="!logins.length"
      :failed="failed.logins"
      @go="(p) => run(() => loadLogins(p))"
    />
  </section>

  <dialog ref="accountDialog">
    <header>
      <h2>{{ account.id ? '编辑账号' : '新增账号' }}</h2>
      <button @click="accountDialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="saveAccount">
      <label
        >账号<input v-model.trim="account.username" :disabled="!!account.id" required maxlength="31"
      /></label>
      <label v-if="!account.id"
        >初始密码<input
          v-model="account.password"
          type="password"
          required
          minlength="10"
          maxlength="72"
          autocomplete="new-password"
      /></label>
      <label
        >角色<select v-model="account.staffRole">
          <option v-for="r in roles" :key="r._id" :value="r._id">{{ r.name }}</option>
        </select></label
      >
      <label v-if="account.id"
        >状态<select v-model="account.status">
          <option value="active">正常</option>
          <option value="disabled">停用</option>
        </select></label
      >
      <p>新账号和重置密码的账号首次登录必须修改密码。修改角色或停用后，该账号会退出登录。</p>
      <t-button type="submit" :loading="busy" block>保存</t-button>
    </form>
  </dialog>
  <dialog ref="resetDialog" @close="reset.password = ''">
    <header>
      <h2>重置密码 · {{ reset.username }}</h2>
      <button @click="resetDialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="submitReset">
      <label
        >临时密码<input
          v-model="reset.password"
          :type="reset.visible ? 'text' : 'password'"
          required
          minlength="10"
          maxlength="72"
          pattern="(?=.*[A-Za-z])(?=.*\d).{10,72}"
          title="至少 10 位，含字母和数字"
          autocomplete="new-password"
          spellcheck="false"
      /></label>
      <div class="tools password-tools">
        <button type="button" :disabled="busy" @click="generate">生成</button>
        <button type="button" :disabled="!reset.password" @click="copyPassword">复制</button>
        <button type="button" :aria-pressed="reset.visible" @click="reset.visible = !reset.visible">
          {{ reset.visible ? '隐藏' : '显示' }}
        </button>
      </div>
      <p>至少 10 位，含字母和数字。重置后该账号立即退出登录，下次登录须修改密码。请通过安全渠道告知本人。</p>
      <t-button type="submit" theme="danger" :loading="busy" block>重置密码</t-button>
    </form>
  </dialog>
  <dialog ref="roleDialog">
    <header>
      <h2>{{ role.existing ? '编辑角色' : '新增角色' }}</h2>
      <button @click="roleDialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="saveRole">
      <label
        >角色编号<input
          v-model.trim="role.id"
          :disabled="role.existing"
          required
          pattern="[a-z][a-z0-9_\-]{1,30}"
          placeholder="如 night_support"
      /></label>
      <label>名称<input v-model.trim="role.name" required maxlength="20" /></label>
      <h3>可用功能</h3>
      <div class="checks">
        <label v-for="s in sectionList" :key="s"
          ><input v-model="role.permissions" type="checkbox" :value="s" />{{
            permissionLabels[s] || s
          }}</label
        >
      </div>
      <h3>数据范围</h3>
      <div class="checks">
        <label v-for="a in areas" :key="a._id"
          ><input v-model="role.scope" type="checkbox" :value="a._id" />{{ a.name }}</label
        >
      </div>
      <p v-if="failed.areas" role="alert">
        无法读取区域列表。保存后数据范围为：{{
          role.scope.length ? role.scope.map(areaName).join('、') : '全部区域'
        }}
        <button v-if="can('areas')" type="button" :disabled="busy" @click="run(loadAreas)">重试</button>
      </p>
      <p>不选区域表示可查看全部区域的订单和司机。选择区域后，只能查看这些区域的订单和司机。</p>
      <t-button type="submit" :loading="busy" block>保存角色</t-button>
    </form>
  </dialog>
</template>
