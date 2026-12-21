<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../api'
import { columns, display } from '../columns'
import { usePagedList } from '../list'
import { busy, refreshPending, run } from '../session'
import RecordTable from './RecordTable.vue'
import DriverPapers from './DriverPapers.vue'

// Drivers apply from the mini program after binding a phone; operators only approve or reject.
// Name, plate or phone, applied with 查询.
const keyword = ref('')
let appliedKeyword = ''
const { items, more, page, failed, total, reload, load } = usePagedList(
  'applications',
  (): Record<string, string> => (appliedKeyword ? { keyword: appliedKeyword } : {}),
)
function search() {
  appliedKeyword = keyword.value
  void reload(0)
}
const header = columns.applications!
const dialog = ref<HTMLDialogElement>()
const target = ref<Row>()
const reason = ref('')
const papers = ref<InstanceType<typeof DriverPapers>>()
onMounted(() => reload(0))
// Approval confirms in a dialog that can also assign the driver's service area.
type Applicant = {
  revision: string
  _id: string
  name: unknown
  plate: unknown
  areas?: { id: string; name: string }[]
}
const approveDialog = ref<HTMLDialogElement>()
const approval = reactive({
  id: '',
  revision: '',
  name: '',
  plate: '',
  areaId: '',
  areas: [] as { id: string; name: string }[],
})
function approve(row: Applicant) {
  void run(async () => {
    const areas =
      row.areas ??
      (await api<{ areas?: { id: string; name: string }[] }>('applicantDetail', { id: row._id })).areas
    Object.assign(approval, {
      id: row._id,
      revision: row.revision,
      name: String(row.name ?? ''),
      plate: String(row.plate ?? ''),
      areaId: '',
      areas: areas ?? [],
    })
    approveDialog.value?.showModal()
  })
}
function confirmApprove() {
  const { id, areaId, revision } = approval
  void run(async () => {
    await api('reviewDriver', { id, revision, approve: true, ...(areaId ? { areaId } : {}) })
    approveDialog.value?.close()
    void MessagePlugin.success('已通过，司机重新打开小程序即可接单')
    await load(page.value)
    void refreshPending()
  })
}
function decide(row: Applicant, yes: boolean) {
  if (yes) approve(row)
  else
    openReject({
      _id: row._id,
      revision: row.revision,
      name: String(row.name ?? ''),
      plate: String(row.plate ?? ''),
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
    await api('reviewDriver', { id: row._id, revision: row.revision, approve: false, reason: reason.value })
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
    <form class="tools" role="search" @submit.prevent="search">
      <input
        v-model.trim="keyword"
        aria-label="姓名、车牌或手机号"
        placeholder="姓名 / 车牌 / 手机号"
        maxlength="30"
      />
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
      @go="reload"
    >
      <template #actions="{ row }">
        <button :disabled="busy" @click="papers?.open(row._id)">查看证件</button>
        <button class="danger" :disabled="busy" @click="openReject(row)">驳回</button>
      </template>
    </RecordTable>
  </section>
  <DriverPapers ref="papers" action="applicantDetail" @changed="reload()" @decide="decide" />
  <dialog ref="approveDialog">
    <header>
      <h2>通过申请</h2>
      <button @click="approveDialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="confirmApprove">
      <p>通过 {{ approval.name }}（{{ approval.plate }}）的司机申请？通过后司机重新打开小程序即可接单。</p>
      <label v-if="approval.areas.length"
        >服务区域<select v-model="approval.areaId">
          <option value="">不限区域</option>
          <option v-for="a in approval.areas" :key="a.id" :value="a.id">{{ a.name }}</option>
        </select></label
      >
      <t-button type="submit" :loading="busy" block>确认通过</t-button>
    </form>
  </dialog>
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
