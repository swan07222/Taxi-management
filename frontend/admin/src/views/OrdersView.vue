<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can } from '../api'
import { columns, display, exportColumns, statuses } from '../columns'
import { usePagedList } from '../list'
import { exportsMade, savedOrderFilters, takeLookup, busy, run } from '../session'
import RecordTable from './RecordTable.vue'
import OrderDetail from '../components/OrderDetail.vue'

const route = useRoute()
const initialStatus: string = route.query.status === 'overdue' ? 'overdue' : ''
const filters = reactive({
  date: '',
  status: initialStatus,
  phone: '',
  driverId: typeof route.query.driverId === 'string' ? route.query.driverId : '',
  areaId: '',
  from: '',
  to: '',
})
const criteria = computed(() => Object.fromEntries(Object.entries(filters).filter(([, v]) => v)))
const { items, more, page, failed, total, load, resultFilter } = usePagedList('orders')
const dirty = computed(() => JSON.stringify(criteria.value) !== JSON.stringify(resultFilter.value))
const exportable = computed(() => !!resultFilter.value && !dirty.value && !failed.value && !busy.value)
// Retry exactly the failed request. Paging and refresh use the displayed scope, never the draft.
let requested: { page: number; query: Record<string, string> }
function fetchRows(next: number, query: Record<string, string>) {
  requested = { page: next, query }
  return run(() => load(next, query), { queue: true })
}
function retry() {
  void fetchRows(requested.page, requested.query)
}
function reload(next = page.value) {
  if (resultFilter.value) void fetchRows(next, resultFilter.value)
  else retry()
}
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
const exact = ref(takeLookup('orders')),
  advanced = ref(false),
  areaFailed = ref(false),
  progress = ref('')
function saveFilter() {
  savedOrderFilters.value = {
    status: filters.status,
    date: filters.date,
    areaId: filters.areaId,
    driverId: filters.driverId,
  }
  void MessagePlugin.success('本次登录期间保留状态、日期、区域和司机筛选')
}
function restore() {
  Object.assign(filters, { phone: '', from: '', to: '' }, savedOrderFilters.value)
  search()
}
async function loadAreas() {
  areaFailed.value = false
  try {
    areas.value = (await api<{ items: typeof areas.value }>('orderAreas')).items
  } catch {
    areaFailed.value = true
  }
}
const areas = ref<{ _id: string; name: string }[]>([])
onMounted(() => {
  search()
  void loadAreas()
  // Links from 异常提醒 open one order directly, after the first page has loaded.
  const id = exact.value || route.query.id
  if (typeof id === 'string') void run(() => show(id), { queue: true })
})
function search() {
  void fetchRows(0, criteria.value)
}

// The detail dialog reloads the current page after staff resolve or judge an order.
const detailDialog = ref<InstanceType<typeof OrderDetail>>()
const show = async (id: string) => {
  await detailDialog.value?.show(id)
}
const open = (id: string) => run(() => show(id))
const refresh = () => load(page.value, resultFilter.value ?? requested.query)
const scope = computed(() => {
  const q = resultFilter.value || {}
  const labels: Record<string, string> = {
    date: '叫车日期',
    status: '状态',
    phone: '乘客手机号',
    driverId: '司机编号',
    areaId: '区域',
    from: '上车点',
    to: '目的地',
  }
  return (
    Object.entries(q)
      .map(([key, value]) => {
        const label =
          key === 'status'
            ? chips.find(([id]) => id === value)?.[1]
            : key === 'areaId'
              ? areas.value.find((a) => a._id === value)?.name
              : value
        return labels[key] + '：' + (label || value)
      })
      .join(' · ') || '全部订单'
  )
})

// Export with the columns staff pick.
const picker = ref<HTMLDialogElement>()
const picked = ref(Object.keys(exportColumns))
function download() {
  const query = resultFilter.value
  if (!exportable.value || !query) return
  if (!picked.value.length) return void MessagePlugin.warning('请至少选择一列')
  void run(async () => {
    const { exportOrders } = await import('../export')
    progress.value = '正在准备导出…'
    try {
      const n = await exportOrders(
        query,
        picked.value,
        (count) => (progress.value = '已读取 ' + count + ' 条，正在生成文件…'),
      )
      progress.value = '已生成 ' + n + ' 条订单'
      exportsMade.value = [
        new Date().toLocaleTimeString() + ' · ' + progress.value,
        ...exportsMade.value,
      ].slice(0, 5)
      picker.value?.close()
    } catch (e) {
      progress.value = '导出失败，请重试'
      throw e
    }
  })
}
</script>
<template>
  <header>
    <h1>叫车订单</h1>
    <div class="tools">
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
      <t-button v-if="can('exportOrders')" :disabled="!exportable" @click="picker?.showModal()"
        >导出筛选结果</t-button
      >
    </div>
  </header>
  <section class="card records order-results">
    <form class="tools lookup" @submit.prevent="exact && open(exact)">
      <input aria-label="订单编号" v-model.trim="exact" placeholder="完整订单编号" maxlength="100" />
      <button :disabled="busy || !exact" type="submit">查订单</button>
      <button class="expand-filters" type="button" :aria-expanded="advanced" @click="advanced = !advanced">
        {{ advanced ? '收起筛选' : '更多筛选' }}
      </button>
    </form>
    <details class="export-list" v-if="exportsMade.length">
      <summary>本次导出记录</summary>
      <p v-for="(entry, i) in exportsMade" :key="i">{{ entry }}</p>
    </details>
    <p
      v-if="!advanced && resultFilter && Object.keys(resultFilter).some((k) => k !== 'status')"
      class="active-filters"
    >
      当前筛选 · {{ scope }}
    </p>
    <p v-if="areaFailed" role="alert">区域筛选加载失败 <button @click="loadAreas">重试加载区域</button></p>
    <form class="tools order-filters" :class="{ expanded: advanced }" @submit.prevent="search">
      <input aria-label="叫车日期" v-model="filters.date" type="date" />
      <select v-model="filters.status" :disabled="busy" @change="search" aria-label="订单状态">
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
      <button type="button" @click="saveFilter">保存常用筛选</button>
      <button v-if="savedOrderFilters" type="button" @click="restore">使用常用筛选</button>
      <t-button :disabled="busy" type="submit">查询</t-button>
    </form>
    <div class="chips" :class="{ expanded: advanced }" role="group" aria-label="订单状态">
      <button
        v-for="[key, text] in chips"
        :key="key"
        type="button"
        :class="{ selected: (resultFilter?.status ?? '') === key && !!resultFilter }"
        :aria-pressed="(resultFilter?.status ?? '') === key && !!resultFilter"
        :disabled="busy"
        @click="pick(key)"
      >
        {{ text }}
      </button>
    </div>
    <p v-if="failed" role="alert">
      {{ resultFilter ? '查询失败，显示上次结果：' + scope : '加载失败' }}
      <button type="button" @click="retry">重试</button>
    </p>
    <p v-else-if="busy && dirty" role="status">正在查询…</p>
    <p v-else-if="dirty && resultFilter" role="status">筛选条件已更改，请点击查询。当前结果：{{ scope }}</p>
    <RecordTable
      :header="header"
      :items="items"
      :page="page"
      :more="more"
      :hide-pager="failed"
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
      <p>导出范围：{{ scope }}。单次最多 10000 条。导出操作会记入操作日志。</p>
      <t-button type="submit" :loading="busy" block>导出 Excel</t-button>
      <p role="status">{{ progress }}</p>
    </form>
  </dialog>
</template>
<style scoped>
.order-results > p {
  padding: 0 20px 16px;
  overflow-wrap: anywhere;
}
.order-results > p button {
  text-decoration: underline;
  min-height: 44px;
}
dialog p {
  overflow-wrap: anywhere;
}
.export-list {
  padding: 8px 16px;
}
.lookup button,
.order-filters button[type='button'] {
  border: 1px solid var(--border);
  padding: 0 10px;
  border-radius: 8px;
  min-height: 44px;
}
.lookup button[type='submit']:enabled {
  background: var(--taxi);
  border-color: var(--taxi);
  font-weight: 600;
}
.lookup button:disabled {
  color: var(--muted);
  background: var(--canvas);
}
.lookup + .order-filters {
  padding-top: 0;
}
@media (max-width: 760px) {
  .order-results .tools.lookup {
    display: flex;
    flex-wrap: nowrap;
    gap: 6px;
  }
  .order-results .tools.lookup button {
    flex: none;
    width: auto;
    padding: 0 7px;
  }
  .order-results .tools.lookup input[aria-label] {
    min-width: 0;
    flex: 1;
    width: 0;
  }
  .order-results .order-filters:not(.expanded) {
    grid-template-columns: 1fr;
  }
  .order-results .order-filters:not(.expanded) select {
    width: 100%;
  }
}
</style>
