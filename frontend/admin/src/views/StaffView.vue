<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type List, type Row } from '../api'
import { display, permissionLabels } from '../columns'
import { confirmTwice } from '../confirm'
import { busy, run } from '../session'
import Pager from './Pager.vue'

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

async function loadAccounts(page = accountsPage.value) {
  const list = await api<List>('staff', { offset: page * 20 })
  accounts.value = list.items
  accountsMore.value = list.more
  accountsPage.value = page
}
async function loadRoles() {
  const result = await api<{ items: Role[]; sections: string[] }>('roles')
  roles.value = result.items
  sectionList.value = result.sections
}
async function loadLogins(page = 0) {
  const list = await api<List>('logins', { offset: page * 20 })
  logins.value = list.items
  loginsMore.value = list.more
  loginsPage.value = page
}
onMounted(() =>
  run(async () => {
    await Promise.all([loadAccounts(0), loadRoles()])
    // Area scopes need the area list; staff without that section just see area ids.
    areas.value = await api<{ items: { _id: string; name: string }[] }>('areas').then(
      (r) => r.items,
      () => [],
    )
  }),
)
function show(next: typeof tab.value) {
  tab.value = next
  if (next === 'logins') void run(() => loadLogins(0))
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
function saveAccount() {
  if (
    account.id &&
    account.status === 'disabled' &&
    !confirmTwice(`停用账号 ${account.username}？该账号会立即退出登录。`)
  )
    return
  void run(async () => {
    await api(
      'saveStaff',
      account.id ? { id: account.id, staffRole: account.staffRole, status: account.status } : account,
    )
    accountDialog.value?.close()
    void MessagePlugin.success(account.id ? '账号已更新' : '账号已创建，首次登录需修改密码')
    await loadAccounts()
  })
}
function resetPassword(row: Row) {
  const password = window.prompt(`为 ${row.username} 设置临时密码（至少 10 位，含字母和数字）`)
  if (!password) return
  if (!confirmTwice(`重置 ${row.username} 的密码？该账号会立即退出登录，下次登录须修改密码。`)) return
  void run(async () => {
    await api('resetPassword', { id: row._id, password, confirmed: true })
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
  void run(async () => {
    await api('saveRole', { id: role.id, name: role.name, permissions: role.permissions, scope: role.scope })
    roleDialog.value?.close()
    void MessagePlugin.success('角色已保存，相关账号重新登录后生效')
    await loadRoles()
  })
}
function removeRole(r: Role) {
  if (!confirmTwice(`删除角色「${r.name}」？`)) return
  void run(async () => {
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
      <p>不选区域表示可查看全部区域的订单和司机。选择区域后，只能查看这些区域的订单和司机。</p>
      <t-button type="submit" :loading="busy" block>保存角色</t-button>
    </form>
  </dialog>
</template>
