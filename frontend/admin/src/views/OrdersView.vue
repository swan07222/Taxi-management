<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can } from '../api'
import { columns, display, exportColumns, statuses } from '../columns'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import RecordTable from './RecordTable.vue'
import OrderDetail from '../components/OrderDetail.vue'

const route = useRoute()
const initialStatus: string = route.query.status === 'overdue' ? 'overdue' : ''
const filters = reactive({
  date: '',
  status: initialStatus,
  phone: '',
  driverId: '',
  areaId: '',
  from: '',
  to: '',
})
let applied = { ...filters }
const { items, more, page, failed, total, reload, load } = usePagedList('orders', () =>
  Object.fromEntries(Object.entries(applied).filter(([, v]) => v)),
)
// Show the driver's name and plate; the raw id stays in exports and the detail dialog.
const header = Object.fromEntries(
  Object.entries(columns.orders!).map(([key, text]) =>
    key === 'driverId' ? ['driver', '司机'] : [key, text],
  ),
)
const chips: [string, string][] = [['', '全部'], ['overdue', '接驾超时'], ...Object.entries(statuses)]
function pick(status: string) {
  filters.status = status
  search()
}
const areas = ref<{ _id: string; name: string }[]>([])
onMounted(() => {
  void reload(0)
  void api<{ items: { _id: string; name: string }[] }>('areas').then(
    (r) => (areas.value = r.items),
    () => undefined,
  )
  // Links from 异常提醒 open one order directly, after the first page has loaded.
  const id = route.query.id
  if (typeof id === 'string') void run(() => show(id), { queue: true })
})
function search() {
  applied = { ...filters }
  void reload(0)
}

// The detail dialog reloads the current page after staff resolve or judge an order.
const detailDialog = ref<InstanceType<typeof OrderDetail>>()
const show = async (id: string) => {
  await detailDialog.value?.show(id)
}
const open = (id: string) => run(() => show(id))
const refresh = () => load(page.value)

// Export with the columns staff pick.
const picker = ref<HTMLDialogElement>()
const picked = ref(Object.keys(exportColumns))
function download() {
  if (!picked.value.length) return void MessagePlugin.warning('请至少选择一列')
  void run(async () => {
    const { exportOrders } = await import('../export')
    await exportOrders(Object.fromEntries(Object.entries(applied).filter(([, v]) => v)), picked.value)
    picker.value?.close()
  })
}
</script>
<template>
  <header>
    <h1>叫车订单</h1>
    <div class="tools">
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
      <t-button v-if="can('exportOrders')" :disabled="busy" @click="picker?.showModal()"
        >导出筛选结果</t-button
      >
    </div>
  </header>
  <section class="card records">
    <form class="tools" @submit.prevent="search">
      <input aria-label="叫车日期" v-model="filters.date" type="date" />
      <select v-model="filters.status" aria-label="订单状态">
        <option value="">全部状态</option>
        <option value="overdue">超时待核实</option>
        <option v-for="(text, key) in statuses" :key="key" :value="key">{{ text }}</option>
      </select>
      <select v-if="areas.length" v-model="filters.areaId" aria-label="区域">
        <option value="">全部区域</option>
        <option v-for="a in areas" :key="a._id" :value="a._id">{{ a.name }}</option>
      </select>
      <input v-model.trim="filters.from" aria-label="上车点" placeholder="上车点关键字" maxlength="40" />
      <input v-model.trim="filters.to" aria-label="目的地" placeholder="目的地关键字" maxlength="40" />
      <input v-model.trim="filters.driverId" aria-label="司机编号" placeholder="司机编号（完整）" />
      <input v-model.trim="filters.phone" aria-label="乘客手机号" placeholder="乘客手机号" maxlength="11" />
      <t-button :disabled="busy" type="submit">查询</t-button>
    </form>
    <div class="chips" role="group" aria-label="订单状态">
      <button
        v-for="[key, text] in chips"
        :key="key"
        type="button"
        :class="{ selected: filters.status === key }"
        :aria-pressed="filters.status === key"
        :disabled="busy"
        @click="pick(key)"
      >
        {{ text }}
      </button>
    </div>
    <RecordTable
      :header="header"
      :items="items"
      :page="page"
      :more="more"
      :failed="failed"
      :total="total"
      :text="(row, key) => display(row, key)"
      @go="reload"
    >
      <template #cell="{ row, column: key }">
        <small v-if="key === 'status' && row.fault && row.status === 'cancelled'">{{
          display(row, 'fault')
        }}</small>
      </template>
      <template #actions="{ row }">
        <button :disabled="busy" @click="open(row._id)">{{ row.overdue ? '超时核实' : '详情' }}</button>
      </template>
    </RecordTable>
  </section>
  <OrderDetail ref="detailDialog" :reload="refresh" />
  <dialog ref="picker">
    <header>
      <h2>选择导出列</h2>
      <button @click="picker?.close()">关闭</button>
    </header>
    <form @submit.prevent="download">
      <div class="checks">
        <label v-for="(text, key) in exportColumns" :key="key"
          ><input v-model="picked" type="checkbox" :value="key" />{{ text }}</label
        >
      </div>
      <p>按当前筛选条件导出，单次最多 10000 条。导出操作会记入操作日志。</p>
      <t-button type="submit" :loading="busy" block>导出 Excel</t-button>
    </form>
  </dialog>
</template>
