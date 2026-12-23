<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, type Row } from '../lib/api'
import { columns, display } from '../lib/columns'
import { askReason, confirmOnce } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { takeLookup, busy, commit, run } from '../lib/session'
import RecordTable from '../components/RecordTable.vue'
import DriverPapers from '../components/DriverPapers.vue'

// Drivers are never created here: they apply in the mini program. The phone comes from their SMS binding.
const status = ref('')
// Name, plate or phone; applied with 查询 so typing does not reload on every key.
const keyword = ref(takeLookup('drivers'))
let appliedKeyword = keyword.value
const { items, more, page, failed, total, reload, load } = usePagedList('drivers', () => {
  const filter: Record<string, string> = {}
  if (status.value) filter.status = status.value
  if (appliedKeyword) filter.keyword = appliedKeyword
  return filter
})
function search() {
  appliedKeyword = keyword.value
  void reload(0)
}
const header = columns.drivers!
const dialog = ref<HTMLDialogElement>()
const empty = { _id: '', name: '', plate: '', vehicleModel: '', seats: '' }
const driver = reactive({ ...empty })
const expiry = reactive({ license: '', vehicleLicense: '', permit: '', insurance: '' })
const dateLabels = { license: '驾驶证', vehicleLicense: '行驶证', permit: '营运证', insurance: '车辆保险' }
const papers = ref<InstanceType<typeof DriverPapers>>()
const areas = ref<{ _id: string; name: string }[]>([])
onMounted(() => {
  void reload(0)
  void loadAreas()
})
const areaStatus = ref('loading'),
  globalScope = ref(false)
async function loadAreas() {
  areaStatus.value = 'loading'
  try {
    const result = await api<{ global: boolean; items: typeof areas.value }>('driverAreas')
    areas.value = result.items
    globalScope.value = result.global
    areaStatus.value = 'ready'
  } catch {
    areaStatus.value = 'failed'
  }
}
const areaName = (id: unknown) => areas.value.find((a) => a._id === id)?.name || String(id || '')
// Whether the driver receives calls at all, and the area they serve.
const rulesDialog = ref<HTMLDialogElement>()
const rules = reactive({ id: '', name: '', dispatchEnabled: true, areaId: '' })
function editRules(row: Row) {
  Object.assign(rules, {
    id: row._id,
    name: row.name,
    dispatchEnabled: row.dispatchEnabled !== false,
    areaId: String(row.areaId || ''),
  })
  rulesDialog.value?.showModal()
}
const areaValid = computed(
  () =>
    areaStatus.value === 'ready' &&
    (rules.areaId ? areas.value.some((a) => a._id === rules.areaId) : globalScope.value),
)
function saveRules() {
  if (!areaValid.value) return
  void run(async () => {
    await api('driverRules', { id: rules.id, dispatchEnabled: rules.dispatchEnabled, areaId: rules.areaId })
    rulesDialog.value?.close()
    await load(page.value)
  })
}
async function ban(row: Row) {
  const reason = await askReason(`封禁 ${row.name}`, '封禁原因（司机可见）', {
    message: '账号立即停止接单，手机号和车牌加入黑名单，不能再次申请。',
    danger: true,
    typed: true,
    confirmText: '封禁',
  })
  if (!reason) return
  void commit(async () => {
    await api('banDriver', { id: row._id, reason, confirmed: true })
    await load(page.value)
  })
}
let revision = ''
function edit(row: Row) {
  void run(async () => {
    // The list may be minutes old: start from the record as it is now, and save only over that version.
    const detail = await api<Row & { expiry: Record<string, string>; revision: string }>('driverDetail', {
      id: row._id,
    })
    for (const key of Object.keys(empty) as (keyof typeof empty)[]) driver[key] = String(detail[key] || '')
    revision = detail.revision
    for (const key of Object.keys(expiry) as (keyof typeof expiry)[]) expiry[key] = detail.expiry[key] || ''
    dialog.value?.showModal()
  })
}
function save() {
  const dates = Object.fromEntries(Object.entries(expiry).filter(([, v]) => v))
  const data = { ...driver, seats: driver.seats ? Number(driver.seats) : '', expiry: dates }
  void run(async () => {
    await api('saveDriver', { id: driver._id, revision, data })
    dialog.value?.close()
    void MessagePlugin.success('车辆资料已保存')
    await load(page.value)
  })
}
async function toggle(row: Row) {
  const enabled = row.status !== 'active'
  const verb = row.status === 'banned' ? '解除封禁' : enabled ? '启用' : '停用'
  let reason = ''
  if (enabled) {
    if (!(await confirmOnce(`确认${verb} ${row.name}？`, { confirmText: verb }))) return
  } else {
    const typed = await askReason(`停用 ${row.name}`, '停用原因（司机可见）', {
      message: '停用后该司机不能接单，可随时重新启用。',
      danger: true,
      confirmText: '停用',
    })
    if (!typed) return
    reason = typed
  }
  void commit(async () => {
    await api('driverStatus', { id: row._id, enabled, reason })
    await load(page.value)
  })
}
// The row menu closes after a choice, on Escape and on a click elsewhere.
function closeMore(e: Event) {
  if (e.type === 'click' && !(e.target as Element).closest('.row-menu')) return
  ;(e.currentTarget as HTMLDetailsElement).open = false
}
function closeOutside(e: Event) {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('.row-more[open]'))
    if (!menu.contains(e.target as Node)) menu.open = false
}
onMounted(() => document.addEventListener('click', closeOutside))
onUnmounted(() => document.removeEventListener('click', closeOutside))
</script>
<template>
  <header>
    <h1>司机管理</h1>
    <div class="tools">
      <form class="tools" role="search" @submit.prevent="search">
        <input
          v-model.trim="keyword"
          aria-label="姓名、车牌或手机号"
          placeholder="姓名 / 车牌 / 手机号"
          maxlength="30"
        />
        <t-button :disabled="busy" type="submit">查询</t-button>
      </form>
      <select v-model="status" aria-label="账号状态" @change="reload(0)">
        <option value="">全部</option>
        <option value="active">正常</option>
        <option value="disabled">停用</option>
        <option value="rejected">未通过</option>
        <option value="banned">封禁</option>
        <option value="changes">资料变更待审</option>
        <option value="expiring">证照即将到期</option>
      </select>
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
    </div>
  </header>
  <section class="card records driver-records">
    <RecordTable
      :header="header"
      :items="items"
      :page="page"
      :more="more"
      :failed="failed"
      :total="total"
      :text="(row, key) => display(row, key, 'drivers')"
      @go="reload"
    >
      <template #cell="{ row, column: key }">
        <small v-if="key === 'name'"
          >{{ row._id }}
          <router-link v-if="can('orders')" :to="{ path: '/orders', query: { driverId: row._id } }"
            >行程记录</router-link
          ></small
        >
        <small v-if="key === 'status' && row.reason">{{ row.reason }}</small>
        <small v-if="key === 'status' && row.changed" class="badge">资料变更待审</small>
        <small v-if="key === 'status' && row.dispatchEnabled === false" class="flag">暂停派单</small>
        <small v-if="key === 'plate' && row.areaId">{{ areaName(row.areaId) }}</small>
      </template>
      <template #actions="{ row }">
        <template v-if="row.status === 'active' || row.status === 'disabled'">
          <button :disabled="busy" @click="papers?.open(row._id)">证照</button>
          <details class="row-more" name="driver-more" @click="closeMore" @keydown.esc="closeMore">
            <summary :aria-label="row.name + '的更多操作'">更多</summary>
            <div class="row-menu">
              <button :disabled="busy" @click="edit(row)">编辑车辆</button>
              <button :disabled="busy" @click="editRules(row)">派单设置</button>
              <button :class="{ danger: row.status === 'active' }" :disabled="busy" @click="toggle(row)">
                {{ row.status === 'active' ? '停用' : '启用' }}
              </button>
              <hr />
              <button class="danger" :disabled="busy" @click="ban(row)">封禁</button>
            </div>
          </details>
        </template>
        <template v-else-if="row.status === 'banned'">
          <button :disabled="busy" @click="editRules(row)">派单设置</button>
          <button :disabled="busy" @click="toggle(row)">解除封禁</button>
        </template>
        <router-link v-else-if="row.status === 'pending'" to="/applications">去审核</router-link>
      </template>
    </RecordTable>
  </section>
  <DriverPapers ref="papers" @changed="reload()" />
  <dialog ref="rulesDialog">
    <header>
      <h2>{{ rules.name }} · 派单设置</h2>
      <button @click="rulesDialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="saveRules">
      <p v-if="areaStatus === 'failed'" role="alert">
        区域加载失败，已暂停保存。<button type="button" @click="loadAreas">重试</button>
      </p>
      <p v-else-if="areaStatus === 'loading'">正在加载区域…</p>
      <p v-else-if="!areaValid" role="alert">当前区域不可用，请重新选择有效区域。</p>
      <label class="checks"
        ><input v-model="rules.dispatchEnabled" type="checkbox" />允许接收派单和查看订单大厅</label
      >
      <label
        >服务区域<select :disabled="areaStatus !== 'ready'" v-model="rules.areaId">
          <option v-if="globalScope" value="">不限区域</option>
          <option v-for="a in areas" :key="a._id" :value="a._id">{{ a.name }}</option>
        </select></label
      >
      <p>限定区域后，该司机只能接这个区域内的订单。暂停派单不影响已接的订单。</p>
      <t-button type="submit" :disabled="!areaValid" :loading="busy" block>保存</t-button>
    </form>
  </dialog>
  <dialog ref="dialog">
    <header>
      <h2>编辑车辆资料</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <form @submit.prevent="save">
      <label>姓名<input required v-model.trim="driver.name" maxlength="30" /></label>
      <label>车牌号<input required v-model.trim="driver.plate" maxlength="14" /></label>
      <label>车型<input required v-model.trim="driver.vehicleModel" maxlength="50" /></label>
      <label>核载人数<input v-model="driver.seats" type="number" min="1" max="9" /></label>
      <label v-for="(label, key) in dateLabels" :key="key">
        {{ label }}有效期<input v-model="expiry[key]" type="date" />
      </label>
      <p>手机号由司机在小程序中短信验证绑定，后台不可修改。</p>
      <t-button type="submit" :loading="busy" block>保存</t-button>
    </form>
  </dialog>
</template>
