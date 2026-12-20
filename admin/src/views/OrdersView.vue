<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { api, can, type Row } from '../api'
import { columns, details, display, statuses } from '../columns'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

const initialStatus: string = useRoute().query.status === 'overdue' ? 'overdue' : ''
const filters = reactive({ date: '', status: initialStatus, phone: '', driverId: '' })
let applied = { ...filters }
const { items, more, page, reload, load } = usePagedList('orders', () => applied)
const header = columns.orders!
const dialog = ref<HTMLDialogElement>()
const detail = ref<Row>()
onMounted(() => reload(0))
function search() {
  applied = { ...filters }
  void reload(0)
}
function open(row: Row) {
  void run(async () => {
    reason.value = ''
    detail.value = await api<Row>('orderDetail', { id: row._id })
    dialog.value?.showModal()
  })
}
const reason = ref('')
function resolvePickup() {
  const row = detail.value
  const note = reason.value.trim()
  if (!row?.canResolve || !note || !window.confirm('已核实双方情况？结束后将解除乘客和司机的订单占用。'))
    return
  void run(async () => {
    await api('resolvePickup', { id: row._id, expectedStatus: row.status, reason: note })
    dialog.value?.close()
    await load(page.value)
  })
}
function download() {
  void run(async () => {
    const { exportOrders } = await import('../export')
    await exportOrders(applied)
  })
}
</script>
<template>
  <header>
    <h1>叫车订单</h1>
    <div class="tools">
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
      <t-button v-if="can('exportOrders')" :disabled="busy" @click="download">导出筛选结果</t-button>
    </div>
  </header>
  <section class="card records">
    <form class="tools" @submit.prevent="search">
      <input aria-label="叫车日期" v-model="filters.date" type="date" />
      <select v-model="filters.status" aria-label="订单状态">
        <option value="">全部状态</option>
        <option value="overdue">接驾超时（30 分钟）</option>
        <option v-for="(text, key) in statuses" :key="key" :value="key">{{ text }}</option>
      </select>
      <input v-model.trim="filters.driverId" aria-label="司机编号" placeholder="司机编号" />
      <input v-model.trim="filters.phone" aria-label="乘客手机号" placeholder="乘客手机号" maxlength="11" />
      <t-button :disabled="busy" type="submit">查询</t-button>
    </form>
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
            {{ display(row, String(key)) }}
          </td>
          <td class="actions">
            <button :disabled="busy" @click="open(row)">{{ row.overdue ? '超时核实' : '详情' }}</button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" @go="reload" />
  </section>
  <dialog ref="dialog" @close="detail = undefined">
    <header>
      <h2>订单详情</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <dl v-if="detail">
      <template v-for="(label, key) in details" :key="key">
        <dt>{{ label }}</dt>
        <dd>{{ display(detail, key) }}</dd>
      </template>
    </dl>
    <form v-if="detail?.canResolve" @submit.prevent="resolvePickup">
      <p>请先联系双方核实。处理原因仅记录在操作日志中。</p>
      <input
        v-model.trim="reason"
        required
        maxlength="100"
        placeholder="填写处理原因"
        aria-label="处理原因"
      />
      <button class="danger" :disabled="busy || !reason.trim()" type="submit">结束超时订单</button>
    </form>
  </dialog>
</template>
