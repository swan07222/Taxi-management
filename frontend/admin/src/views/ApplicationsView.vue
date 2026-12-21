<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../api'
import { columns, display } from '../columns'
import { usePagedList } from '../list'
import { busy, refreshPending, run } from '../session'
import Pager from './Pager.vue'
import DriverPapers from './DriverPapers.vue'

// Drivers apply from the mini program after binding a phone; operators only approve or reject.
const { items, more, page, reload, load } = usePagedList('drivers', () => ({ status: 'pending' }))
const header = columns.applications!
const dialog = ref<HTMLDialogElement>()
const target = ref<Row>()
const reason = ref('')
const papers = ref<InstanceType<typeof DriverPapers>>()
onMounted(() => reload(0))
function approve(row: Row) {
  if (!window.confirm(`通过 ${row.name}（${row.plate}）的司机申请？`)) return
  void run(async () => {
    await api('reviewDriver', { id: row._id, approve: true })
    void MessagePlugin.success('已通过，司机重新打开小程序即可接单')
    await load(page.value)
    void refreshPending()
  })
}
function openReject(row: Row) {
  target.value = row
  reason.value = ''
  dialog.value?.showModal()
}
function reject() {
  const row = target.value
  if (!row) return
  void run(async () => {
    await api('reviewDriver', { id: row._id, approve: false, reason: reason.value })
    dialog.value?.close()
    void MessagePlugin.success('已驳回，申请人会看到驳回原因')
    await load(page.value)
    void refreshPending()
  })
}
</script>
<template>
  <header>
    <h1>司机审核</h1>
    <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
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
            {{ display(row, String(key)) }}
          </td>
          <td class="actions">
            <button :disabled="busy" @click="papers?.open(row._id)">查看证件</button>
            <button :disabled="busy" @click="approve(row)">通过</button>
            <button class="danger" :disabled="busy" @click="openReject(row)">驳回</button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" @go="reload" />
  </section>
  <DriverPapers ref="papers" />
  <dialog ref="dialog">
    <header>
      <h2>驳回申请</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="reject">
      <p>{{ target?.name }} · {{ target?.plate }}</p>
      <label>驳回原因（申请人可见）<textarea v-model.trim="reason" required maxlength="100" /></label>
      <t-button type="submit" theme="danger" :loading="busy" block>确认驳回</t-button>
    </form>
  </dialog>
</template>
