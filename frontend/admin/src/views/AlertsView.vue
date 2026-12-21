<script setup lang="ts">
import { onMounted, reactive } from 'vue'
import { api, type Row } from '../api'
import { columns, display } from '../columns'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

// 异常提醒: raised by the trip service for detours, long stops, fatigue, frequent cancels, fare
// changes and SOS presses. Staff check each one and record what they did.
const filters = reactive({ handled: 'open', kind: '' })
let applied = { ...filters }
const { items, more, page, reload, load } = usePagedList('alerts', () => applied)
const header = columns.alerts!
onMounted(() => reload(0))
function search() {
  applied = { ...filters }
  void reload(0)
}
function handle(row: Row) {
  const note = window.prompt('处理说明（如：已电话联系司机，乘客安全）')?.trim()
  if (!note) return
  void run(async () => {
    await api('handleAlert', { id: row._id, note })
    await load(page.value)
  })
}
</script>
<template>
  <header>
    <h1>异常提醒</h1>
    <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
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
      </select>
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
        <tr v-for="row in items" :key="row._id" :class="{ flag: row.kind === 'sos' && !row.handled }">
          <td v-for="(labelText, key) in header" :key="key" :data-label="labelText">
            {{ display(row, String(key)) }}<small v-if="key === 'handled' && row.note">{{ row.note }}</small>
            <small v-if="key === 'orderId' && row.driverId">司机 {{ row.driverId }}</small>
          </td>
          <td class="actions">
            <router-link v-if="row.orderId" :to="'/orders?id=' + row.orderId">订单</router-link>
            <button v-if="!row.handled" :disabled="busy" @click="handle(row)">处理</button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" @go="reload" />
  </section>
</template>
