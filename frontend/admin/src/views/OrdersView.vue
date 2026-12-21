<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, type Row } from '../api'
import { columns, details, display, exportColumns, faults, statuses } from '../columns'
import { confirmTwice, yuan } from '../confirm'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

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
const { items, more, page, reload, load } = usePagedList('orders', () =>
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
  // Links from 异常提醒 open one order directly.
  if (typeof route.query.id === 'string') open(route.query.id)
})
function search() {
  applied = { ...filters }
  void reload(0)
}

type Line = { kind: string; label: string; amount: number }
type Sensitive = {
  route: [number, number, number][]
  contacts: { by: string; at: number }[]
  privacyNumber: string
  recordings: { callId: string; url: string; seconds: number; createdAt: number }[]
}
type Detail = Row & {
  fareLines: Line[]
  adjustments: { amount: number; reason: string; by: string }[]
  sensitive: Sensitive | null
}
const dialog = ref<HTMLDialogElement>()
const detail = ref<Detail>()
function open(id: string) {
  void run(async () => {
    reason.value = ''
    detail.value = await api<Detail>('orderDetail', { id })
    judgment.fault = String(detail.value.fault || 'none')
    judgment.reason = ''
    if (!dialog.value?.open) dialog.value?.showModal()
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
function closeTrip() {
  const row = detail.value
  const note = reason.value.trim()
  if (!row?.canCloseTrip || !note) return
  if (!confirmTwice('按已记录的轨迹结束该行程并计算车费？')) return
  void run(async () => {
    await api('closeTrip', { id: row._id, reason: note, confirmed: true })
    dialog.value?.close()
    await load(page.value)
  })
}
// Who was responsible for a cancellation. A driver fault counts in the driver's service score.
const judgment = reactive({ fault: 'none', reason: '' })
function judge() {
  const row = detail.value
  if (!row || !judgment.reason) return
  if (!window.confirm(`判定为「${faults[judgment.fault]}」？`)) return
  void run(async () => {
    await api('judgeFault', { id: row._id, fault: judgment.fault, reason: judgment.reason })
    void MessagePlugin.success('责任已更新')
    open(row._id)
    await load(page.value)
  })
}
const minutes = (s: unknown) => (typeof s === 'number' ? Math.round(s / 60) + ' 分钟' : '—')
const km = (m: unknown) => (typeof m === 'number' && m > 0 ? (m / 1000).toFixed(1) + ' 公里' : '—')
const time = (ms: number) => display({ _id: '', createdAt: ms }, 'createdAt')
// A simple outline of the recorded route.
function outline(track: [number, number, number][]) {
  if (track.length < 2) return ''
  const xs = track.map((p) => p[0])
  const ys = track.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const scale = 220 / Math.max(x1 - x0, y1 - y0, 1e-6)
  return track.map(([x, y]) => `${10 + (x - x0) * scale},${230 - (y - y0) * scale}`).join(' ')
}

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
            <small v-if="key === 'status' && row.fault && row.status === 'cancelled'">{{
              display(row, 'fault')
            }}</small>
          </td>
          <td class="actions">
            <button :disabled="busy" @click="open(row._id)">{{ row.overdue ? '超时核实' : '详情' }}</button>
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
    <template v-if="detail">
      <dl>
        <template v-for="(label, key) in details" :key="key">
          <dt>{{ label }}</dt>
          <dd>{{ display(detail, key) }}</dd>
        </template>
        <dt>乘客备注</dt>
        <dd>{{ detail.note || '—' }}</dd>
        <dt>预估里程</dt>
        <dd>{{ km(detail.estimateMeters) }}</dd>
        <dt>实际里程</dt>
        <dd>{{ km(detail.meters) }}</dd>
        <dt>行程时长</dt>
        <dd>{{ minutes(detail.seconds) }}（等候 {{ minutes(detail.waitSeconds) }}）</dd>
        <dt>联系记录</dt>
        <dd>{{ detail.contactCount }} 次</dd>
        <template v-if="detail.status === 'cancelled'">
          <dt>取消责任</dt>
          <dd>{{ display(detail, 'fault') }}</dd>
        </template>
      </dl>
      <template v-if="detail.fareLines.length">
        <h3>费用明细</h3>
        <ul class="lines">
          <li v-for="line in detail.fareLines" :key="line.kind + line.label">
            <span>{{ line.label }}</span><span>{{ yuan(line.amount) }} 元</span>
          </li>
          <li>
            <b>合计</b><b>{{ yuan(detail.fare) }} 元</b>
          </li>
        </ul>
        <p v-for="(a, i) in detail.adjustments" :key="i" class="note">
          {{ a.by === 'admin' ? '平台' : '司机' }}调整 {{ yuan(a.amount) }} 元：{{ a.reason }}
        </p>
      </template>
      <template v-if="detail.sensitive">
        <h3>行程轨迹与通话（敏感信息，查看已记入日志）</h3>
        <svg
          v-if="outline(detail.sensitive.route)"
          viewBox="0 0 240 240"
          width="200"
          height="200"
          aria-label="行程轨迹"
        >
          <polyline :points="outline(detail.sensitive.route)" fill="none" stroke="#16160f" stroke-width="2" />
        </svg>
        <p v-else class="note">没有记录到轨迹</p>
        <p v-if="detail.sensitive.privacyNumber">隐私号：{{ detail.sensitive.privacyNumber }}</p>
        <ul class="lines">
          <li v-for="(c, i) in detail.sensitive.contacts" :key="'c' + i">
            <span>{{ c.by === 'driver' ? '司机联系乘客' : '乘客联系司机' }}</span><small>{{
              time(c.at)
            }}</small>
          </li>
          <li v-for="r in detail.sensitive.recordings" :key="r.callId">
            <span>通话录音 {{ r.seconds }} 秒</span>
            <a v-if="r.url" :href="r.url" target="_blank" rel="noopener noreferrer">播放</a>
          </li>
        </ul>
      </template>
      <form v-if="detail.status === 'cancelled' && can('judgeFault')" @submit.prevent="judge">
        <h3>判定取消责任</h3>
        <div class="checks">
          <label v-for="(text, key) in faults" :key="key"
            ><input v-model="judgment.fault" type="radio" :value="key" />{{ text }}</label
          >
        </div>
        <input
          v-model.trim="judgment.reason"
          required
          maxlength="100"
          placeholder="判定依据"
          aria-label="判定依据"
        />
        <button :disabled="busy || !judgment.reason" type="submit">保存判定</button>
      </form>
      <form v-if="detail.canResolve" @submit.prevent="resolvePickup">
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
      <form v-if="detail.canCloseTrip" @submit.prevent="closeTrip">
        <p>行程已持续超过 4 小时。请联系司机和乘客核实后结束，车费按已记录的轨迹计算。</p>
        <input
          v-model.trim="reason"
          required
          maxlength="100"
          placeholder="填写处理原因"
          aria-label="处理原因"
        />
        <button class="danger" :disabled="busy || !reason.trim()" type="submit">结束行程</button>
      </form>
    </template>
  </dialog>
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
