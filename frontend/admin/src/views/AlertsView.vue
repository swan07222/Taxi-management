<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, reactive, watch } from 'vue'
import { useRoute } from 'vue-router'
import { can, username, api, type Row } from '../lib/api'
import { columns, display } from '../lib/columns'
import { askReason } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { busy, refreshPending, commit, run, wake } from '../lib/session'
import RecordTable from '../components/RecordTable.vue'

// 异常提醒: raised by the trip service for detours, long stops, fatigue, frequent cancels, fare
// changes and SOS presses. Staff check each one and record what they did.
// The SOS banner links here with ?kind=sos.
const kind = String(useRoute().query.kind || '')
const filters = reactive({ handled: 'open', kind: ['silent', 'sos', 'longStop'].includes(kind) ? kind : '' })
let applied = { ...filters }
const { items, more, page, failed, total, reload, load } = usePagedList('alerts', () => applied)
const header = columns.alerts!
const now = ref(Date.now())
const activeId = ref('')
const current = computed(() => items.value.find((r) => r._id === activeId.value))
const contact = ref<{ phone: string; point: string }>()
const incident = ref<HTMLDialogElement>()
const states: Record<string, string> = {
  open: '待接手',
  claimed: '已接手',
  investigating: '核实中',
  escalated: '已升级，待接手',
  resolved: '已解决',
}
function inspect(row: Row) {
  contact.value = undefined
  activeId.value = row._id
  incident.value?.showModal()
}
function reveal(row: Row) {
  const version = row.locationVersion
  void run(async () => {
    const result = await api<{ phone: string; point: string }>('sosContact', { id: row._id })
    if (
      current.value?._id === row._id &&
      !current.value.handled &&
      current.value.locationVersion === version &&
      incident.value?.open
    )
      contact.value = result
  })
}
watch(wake, () => {
  if (!document.hidden) void reload()
})
watch(current, (row, previous) => {
  if (!row || row.handled || row.locationVersion !== previous?.locationVersion) contact.value = undefined
})
let clock = 0
function refreshVisible() {
  if (!document.hidden && !busy.value) void reload()
}
let timer = 0
onMounted(() => {
  clock = window.setInterval(() => (now.value = Date.now()), 1000)
  void reload(0)
  document.addEventListener('visibilitychange', refreshVisible)
  timer = window.setInterval(refreshVisible, 15000)
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', refreshVisible)
  window.clearInterval(clock)
  window.clearInterval(timer)
})
function search() {
  applied = { ...filters }
  void reload(0)
}
async function handle(row: Row, stage: string) {
  const takeover = !!row.responder && row.responseState !== 'escalated'
  const claim = stage === 'claimed'
  const title = claim
    ? '接手'
    : stage === 'resolved'
      ? '解决'
      : stage === 'escalated'
        ? '升级'
        : '记录核实进展'
  // Close the native dialog before opening the shared confirmation.
  incident.value?.close()
  const note =
    claim && !takeover
      ? ''
      : await askReason(title + '提醒', '处理说明', {
          message: claim
            ? '将替换当前负责人 ' + row.responder
            : stage === 'resolved'
              ? '确认已核实情况并完成处置。'
              : '请记录进展和下一步安排。',
          input: { label: '处理说明', placeholder: '请勿填写电话等个人信息', maxlength: 100 },
          confirmText: '确认' + title,
        })
  if ((!claim || takeover) && !note) return inspect(row)
  void commit(async () => {
    await api('handleAlert', { id: row._id, note, stage, takeover, respondedAt: row.respondedAt })
    void refreshPending()
    await load(page.value)
    if (stage !== 'resolved' && items.value.some((i) => i._id === row._id)) inspect(row)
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
  <p v-if="items.some((r) => r.kind === 'sos' && !r.handled)" class="sos-alert" role="alert">
    有未处理的紧急求助，请立即联系求助人。无区域求助由全平台值班人员接手。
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
        <small v-if="key === 'handled'"
          >{{ states[String(row.responseState || 'open')] }} {{ row.responder }}</small
        >
        <small v-if="key === 'orderId' && row.unassigned">全平台值班</small>
        <small v-if="key === 'handled' && row.note">{{ row.note }}</small>
        <small v-if="key === 'orderId' && row.driverId">司机 {{ row.driverId }}</small>
      </template>
      <template #actions="{ row }">
        <router-link v-if="row.orderId && can('orders')" :to="'/orders?id=' + row.orderId">订单</router-link>
        <button :disabled="busy" @click="inspect(row)">{{ row.handled ? '查看' : '处理' }}</button>
      </template>
    </RecordTable>
  </section>
  <dialog class="incident" ref="incident" @close="contact = undefined">
    <header>
      <h2>{{ current?.kind === 'sos' ? '紧急求助' : '异常详情' }}</h2>
      <button @click="incident?.close()">关闭</button>
    </header>
    <template v-if="current">
      <p>
        {{ states[String(current.responseState || 'open')] }} · {{ current.responder || '暂无负责人' }}
        <span v-if="!current.handled && current.createdAt">
          · 已过 {{ Math.max(0, Math.floor((now - Number(current.createdAt)) / 1000)) }} 秒</span
        >
      </p>
      <p>{{ current.detail }}</p>
      <p v-if="current.note">最近记录 · {{ current.note }}</p>
      <router-link
        v-if="current.orderId && can('orders')"
        :to="{ path: '/orders', query: { id: String(current.orderId) } }"
        >查看订单</router-link
      >
      <template v-if="!current.handled">
        <section v-if="current.kind === 'sos'">
          <p>
            {{ current.reporter }}求助 · {{ current.orderId ? '已关联订单' : '无关联订单' }} ·
            {{ current.unassigned ? '全平台值班' : '所属区域值班' }}
          </p>
          <p v-if="current.locationVersion === 2 && !contact" role="status">已收到最新定位</p>
          <template v-if="contact">
            <p>
              <a v-if="contact.phone" :href="'tel:' + contact.phone">回拨 {{ contact.phone }}</a
              ><strong v-else>暂无可用电话</strong>
            </p>
            <a
              v-if="contact.point"
              target="_blank"
              rel="noreferrer"
              :href="
                'https://apis.map.qq.com/uri/v1/marker?marker=coord:' + contact.point + '&referer=jindalai'
              "
              >在腾讯地图查看 {{ contact.point }}</a
            >
            <p v-else>未提供有效定位</p>
          </template>
          <button v-else-if="can('sensitive')" :disabled="busy" @click="reveal(current)">
            查看求助电话和定位（留痕）
          </button>
          <p v-else>请联系有敏感信息权限的值班人员回拨。</p>
        </section>
        <div class="tools">
          <button
            class="claim"
            v-if="current.responder !== username || current.responseState === 'escalated'"
            :disabled="busy"
            @click="handle(current, 'claimed')"
          >
            {{ current.responder ? '接管处理' : '确认接手' }}
          </button>
          <template v-else>
            <button :disabled="busy" @click="handle(current, 'investigating')">记录核实进展</button>
            <button :disabled="busy" @click="handle(current, 'escalated')">升级处理</button>
            <button :disabled="busy" @click="handle(current, 'resolved')">确认解决</button>
          </template>
        </div>
      </template>
    </template>
    <p v-else>列表已更新，请关闭并重新查询。</p>
  </dialog>
</template>
<style scoped>
.incident p {
  margin: 8px 0;
  overflow-wrap: anywhere;
}
.incident section {
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--canvas);
  margin: 12px 0;
}
.incident section p {
  margin: 0;
}
.incident a,
.incident .tools button,
.incident section button {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  margin-top: 8px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.incident .tools button {
  flex: auto;
}
.incident .tools .claim {
  font-weight: 700;
  color: var(--on-accent);
  background: var(--taxi);
  border-color: var(--taxi);
}
</style>
