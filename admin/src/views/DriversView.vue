<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../api'
import { columns, display } from '../columns'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

// Drivers are never created here: they apply in the mini program. The phone comes from their SMS binding.
const status = ref('')
const { items, more, page, reload, load } = usePagedList('drivers', (): Record<string, string> =>
  status.value ? { status: status.value } : {},
)
const header = columns.drivers!
const dialog = ref<HTMLDialogElement>()
const empty = { _id: '', name: '', plate: '', vehicleModel: '' }
const driver = reactive({ ...empty })
onMounted(() => reload(0))
function edit(row: Row) {
  for (const key of Object.keys(empty) as (keyof typeof empty)[]) driver[key] = String(row[key] || '')
  dialog.value?.showModal()
}
function save() {
  void run(async () => {
    await api('saveDriver', { id: driver._id, data: driver })
    dialog.value?.close()
    void MessagePlugin.success('车辆资料已保存')
    await load(page.value)
  })
}
function toggle(row: Row) {
  const enabled = row.status !== 'active'
  if (!window.confirm(`确认${enabled ? '启用' : '停用'} ${row.name}？`)) return
  const reason = enabled ? '' : window.prompt('请填写停用原因')?.trim()
  if (!enabled && !reason) return
  void run(async () => {
    await api('driverStatus', { id: row._id, enabled, reason })
    await load(page.value)
  })
}
</script>
<template>
  <header>
    <h1>司机管理</h1>
    <div class="tools">
      <select v-model="status" aria-label="账号状态" @change="reload(0)">
        <option value="">全部</option>
        <option value="active">正常</option>
        <option value="disabled">停用</option>
        <option value="rejected">未通过</option>
      </select>
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
    </div>
  </header>
  <section class="card records">
    <table>
      <thead>
        <tr>
          <th v-for="(text, key) in header" :key="key">{{ text }}</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in items" :key="row._id">
          <td v-for="(labelText, key) in header" :key="key" :data-label="labelText">
            {{ display(row, String(key), 'drivers') }}<small v-if="key === 'name'">{{ row._id }}</small>
            <small v-if="key === 'status' && row.reason">{{ row.reason }}</small>
          </td>
          <td class="actions">
            <template v-if="row.status === 'active' || row.status === 'disabled'">
              <button :disabled="busy" @click="edit(row)">编辑车辆</button>
              <button :class="{ danger: row.status === 'active' }" :disabled="busy" @click="toggle(row)">
                {{ row.status === 'active' ? '停用' : '启用' }}
              </button>
            </template>
            <router-link v-else-if="row.status === 'pending'" to="/applications">去审核</router-link>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" @go="reload" />
  </section>
  <dialog ref="dialog">
    <header>
      <h2>编辑车辆资料</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="save">
      <label>姓名<input required v-model.trim="driver.name" maxlength="30" /></label>
      <label>车牌号<input required v-model.trim="driver.plate" maxlength="14" /></label>
      <label>车型<input required v-model.trim="driver.vehicleModel" maxlength="50" /></label>
      <p>手机号由司机在小程序中短信验证绑定，后台不可修改。</p>
      <t-button type="submit" :loading="busy" block>保存</t-button>
    </form>
  </dialog>
</template>
