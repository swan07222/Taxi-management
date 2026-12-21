<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { api, can, type Row } from '../api'
import { columns, display } from '../columns'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

// Passengers with their order count, completion rate and complaints upheld against them.
const filters = reactive({ flagged: '', phone: '' })
let applied = { ...filters }
const { items, more, page, reload, load } = usePagedList('passengers', () => applied)
const header = columns.passengers!
onMounted(() => reload(0))
function search() {
  applied = { ...filters }
  void reload(0)
}

type Detail = Row & { history: Row[]; tickets: Row[] }
const dialog = ref<HTMLDialogElement>()
const detail = ref<Detail>()
function open(row: Row) {
  void run(async () => {
    detail.value = await api<Detail>('passengerDetail', { id: row._id })
    dialog.value?.showModal()
  })
}
async function refresh(id: string) {
  await load(page.value)
  if (detail.value?._id === id) detail.value = await api<Detail>('passengerDetail', { id })
}
function flag(row: Row) {
  const flagged = !row.flagged
  if (!window.confirm(flagged ? '标记该乘客为重点关注？' : '取消对该乘客的标记？')) return
  void run(async () => {
    await api('flagPassenger', { id: row._id, flagged })
    await refresh(row._id)
  })
}
function block(row: Row) {
  const enabled = row.status !== 'active'
  const reason = enabled ? '' : window.prompt('请填写封禁原因')?.trim()
  if (!enabled && !reason) return
  if (!window.confirm('确认' + (enabled ? '解封' : '封禁') + '该乘客？')) return
  void run(async () => {
    await api('passengerStatus', { id: row._id, enabled, reason })
    await refresh(row._id)
  })
}
const orderColumns = {
  createdAt: '叫车时间',
  pickupAddress: '上车点',
  destinationAddress: '目的地',
  fare: '车费',
  status: '状态',
}
const ticketColumns = {
  createdAt: '时间',
  kind: '类型',
  fromRole: '来源',
  category: '分类',
  status: '状态',
  fault: '责任',
}
</script>
<template>
  <header>
    <h1>乘客管理</h1>
    <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
  </header>
  <section class="card records">
    <form class="tools" @submit.prevent="search">
      <select v-model="filters.flagged" aria-label="标记">
        <option value="">全部乘客</option>
        <option value="yes">已标记关注</option>
      </select>
      <input v-model.trim="filters.phone" aria-label="手机号" placeholder="完整手机号" maxlength="11" />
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
            <small v-if="key === 'phone' && row.flagged" class="flag">已标记</small>
          </td>
          <td class="actions">
            <button :disabled="busy" @click="open(row)">详情</button>
            <button
              v-if="can('passengerStatus')"
              :class="{ danger: row.status === 'active' }"
              :disabled="busy"
              @click="block(row)"
            >
              {{ row.status === 'active' ? '封禁' : '解封' }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" @go="reload" />
  </section>
  <dialog ref="dialog" @close="detail = undefined">
    <header>
      <h2>乘客详情</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <template v-if="detail">
      <dl>
        <dt>手机号</dt>
        <dd>{{ detail.phone }}<span v-if="detail.flagged" class="flag"> · 已标记关注</span></dd>
        <dt>称呼</dt>
        <dd>{{ detail.nickname || '—' }}</dd>
        <dt>账号状态</dt>
        <dd>{{ display(detail, 'status') }}</dd>
        <dt>叫车 / 完成</dt>
        <dd>{{ detail.orders }} / {{ detail.completed }}（完成率 {{ detail.completion ?? '—' }}%）</dd>
        <dt>取消次数</dt>
        <dd>{{ detail.cancelled }}</dd>
        <dt>被投诉成立</dt>
        <dd>{{ detail.complaints }}</dd>
      </dl>
      <div class="tools">
        <button :disabled="busy" @click="flag(detail)">{{ detail.flagged ? '取消标记' : '标记关注' }}</button>
      </div>
      <h3>最近订单</h3>
      <table>
        <thead>
          <tr>
            <th v-for="(text, key) in orderColumns" :key="key">{{ text }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="o in detail.history" :key="o._id">
            <td v-for="(text, key) in orderColumns" :key="key" :data-label="text">{{ display(o, key) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="!detail.history.length" class="empty">暂无订单</p>
      <h3>投诉与工单</h3>
      <table>
        <thead>
          <tr>
            <th v-for="(text, key) in ticketColumns" :key="key">{{ text }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in detail.tickets" :key="t._id">
            <td v-for="(text, key) in ticketColumns" :key="key" :data-label="text">{{ display(t, key) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="!detail.tickets.length" class="empty">暂无记录</p>
    </template>
  </dialog>
</template>
