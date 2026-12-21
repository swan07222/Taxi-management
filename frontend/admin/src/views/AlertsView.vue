<script setup lang="ts">
import { onMounted, onUnmounted, reactive } from 'vue'
import { useRoute } from 'vue-router'
import { api, type Row } from '../api'
import { columns, display } from '../columns'
import { askReason } from '../confirm'
import { usePagedList } from '../list'
import { busy, refreshPending, run } from '../session'
import RecordTable from './RecordTable.vue'

// 异常提醒: raised by the trip service for detours, long stops, fatigue, frequent cancels, fare
// changes and SOS presses. Staff check each one and record what they did.
// The SOS banner links here with ?kind=sos.
const filters = reactive({ handled: 'open', kind: useRoute().query.kind === 'sos' ? 'sos' : '' })
let applied = { ...filters }
const { items, more, page, failed, total, reload, load } = usePagedList('alerts', () => applied)
const header = columns.alerts!
// New alerts, SOS calls above all, show up without a manual refresh.
let timer = 0
onMounted(() => {
  void reload(0)
  timer = window.setInterval(() => {
    if (!document.hidden && !busy.value) void reload()
  }, 15000)
})
onUnmounted(() => window.clearInterval(timer))
function search() {
  applied = { ...filters }
  void reload(0)
}
async function handle(row: Row) {
  const note = await askReason('处理异常提醒', '处理说明', {
    message: row.kind === 'sos' ? '请确认已联系乘客和司机，必要时已报警。' : undefined,
    input: { label: '处理说明', placeholder: '如：已电话联系司机，乘客安全', maxlength: 100 },
    confirmText: '标记已处理',
  })
  if (!note) return
  void run(async () => {
    await api('handleAlert', { id: row._id, note })
    await load(page.value)
    void refreshPending()
  })
}
</script>
<template>
  <header>
    <h1>异常提醒</h1>
    <div class="tools">
      <small>每 15 秒自动刷新</small>
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
    </div>
  </header>
  <p v-if="items.some((r) => r.kind === 'sos' && !r.handled)" role="alert">
    有未处理的紧急求助，请立即联系乘客和司机，必要时报警。
  </p>
  <section class="card records">
    <form class="tools" @submit.prevent="search">
      <select v-model="filters.handled" aria-label="处理状态">
        <option value="open">待处理</option>
        <option value="done">已处理</option>
        <option value="">全部</option>
      </select>
      <select v-model="filters.kind" aria-label="类型">
        <option value="">全部类型</option>
        <option value="sos">紧急求助</option>
        <option value="detour">绕路</option>
        <option value="longStop">长时间停留</option>
        <option value="fatigue">疲劳驾驶</option>
        <option value="frequentCancel">频繁取消</option>
        <option value="fareChange">费用调整</option>
        <option value="silent">定位中断</option>
      </select>
      <t-button :disabled="busy" type="submit">查询</t-button>
    </form>
    <RecordTable
      :header="header"
      :items="items"
      :page="page"
      :more="more"
      :failed="failed"
      :total="total"
      :text="(row, key) => display(row, key)"
      :row-class="(row) => ({ flag: row.kind === 'sos' && !row.handled })"
      @go="reload"
    >
      <template #cell="{ row, column: key }">
        <small v-if="key === 'handled' && row.note">{{ row.note }}</small>
        <small v-if="key === 'orderId' && row.driverId">司机 {{ row.driverId }}</small>
      </template>
      <template #actions="{ row }">
        <router-link v-if="row.orderId" :to="'/orders?id=' + row.orderId">订单</router-link>
        <button v-if="!row.handled" :disabled="busy" @click="handle(row)">处理</button>
      </template>
    </RecordTable>
  </section>
</template>
