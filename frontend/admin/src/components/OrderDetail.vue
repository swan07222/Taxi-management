<script setup lang="ts">
// 订单详情: the order, its fare lines, the sensitive trip record, and the staff decisions on it
// (cancellation responsibility, ending an overdue pickup or trip, assigning or re-dispatching a call).
import { reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can, type Row } from '../api'
import { details, display, faults } from '../columns'
import { askReason, confirmOnce, confirmTwice, yuan } from '../confirm'
import { busy, run } from '../session'

// Reloads the list behind the dialog after a change.
const props = defineProps<{ reload: () => Promise<unknown> }>()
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
  canAssign?: boolean
  canExtend?: boolean
  canRequeue?: boolean
  // Minutes since the driver's last location during the trip, when it has stopped arriving.
  silentMinutes?: number | null
}
type Candidate = { _id: string; name: string; plate: string; meters: number }
const dialog = ref<HTMLDialogElement>()
const detail = ref<Detail>()
async function show(id: string) {
  reason.value = ''
  candidates.value = undefined
  detail.value = await api<Detail>('orderDetail', { id })
  judgment.fault = String(detail.value.fault || 'none')
  judgment.reason = ''
  if (!dialog.value?.open) dialog.value?.showModal()
}
const reason = ref('')
async function resolvePickup() {
  const row = detail.value
  const note = reason.value.trim()
  if (!row?.canResolve || !note) return
  const question = '已核实双方情况？结束后将解除乘客和司机的订单占用。'
  if (!(await confirmOnce(question, { danger: true, confirmText: '结束订单' }))) return
  void run(async () => {
    await api('resolvePickup', { id: row._id, expectedStatus: row.status, reason: note })
    dialog.value?.close()
    await props.reload()
  })
}
async function closeTrip() {
  const row = detail.value
  const note = reason.value.trim()
  if (!row?.canCloseTrip || !note) return
  if (!(await confirmTwice('按已记录的轨迹结束该行程并计算车费？', { confirmText: '结束行程' }))) return
  void run(async () => {
    await api('closeTrip', { id: row._id, reason: note, confirmed: true })
    dialog.value?.close()
    await props.reload()
  })
}
// Who was responsible for a cancellation. A driver fault counts in the driver's service score.
const judgment = reactive({ fault: 'none', reason: '' })
async function judge() {
  const row = detail.value
  if (!row || !judgment.reason) return
  if (!(await confirmOnce(`判定为「${faults[judgment.fault]}」？`, { confirmText: '保存判定' }))) return
  void run(async () => {
    await api('judgeFault', { id: row._id, fault: judgment.fault, reason: judgment.reason })
    void MessagePlugin.success('责任已更新')
    // Refresh the dialog only if it is still open; closing it meanwhile must not reopen it.
    if (dialog.value?.open) await show(row._id)
    await props.reload()
  })
}
// Staff dispatch: offer a waiting call to one driver, give it more time, or take an accepted call
// back from its driver. The dialog shows the new state afterwards.
async function changed(id: string, message: string) {
  void MessagePlugin.success(message)
  if (dialog.value?.open) await show(id)
  await props.reload()
}
const candidates = ref<Candidate[]>()
const chosen = ref('')
function findDrivers() {
  const row = detail.value
  if (!row?.canAssign) return
  void run(async () => {
    candidates.value = await api<Candidate[]>('assignCandidates', { id: row._id })
    chosen.value = candidates.value[0]?._id || ''
  })
}
async function assign() {
  const row = detail.value
  const driver = candidates.value?.find((c) => c._id === chosen.value)
  if (!row?.canAssign || !driver) return
  if (!(await confirmOnce(`将这单指派给 ${driver.name}（${driver.plate}）？`, { confirmText: '指派' })))
    return
  void run(async () => {
    await api('assignOrder', { id: row._id, driverId: driver._id })
    await changed(row._id, '已指派，等待司机确认')
  })
}
const extension = ref(5)
function extend() {
  const row = detail.value
  const minutes = Math.round(Number(extension.value))
  if (!row?.canExtend || !(minutes >= 1 && minutes <= 15))
    return void MessagePlugin.warning('请填写 1–15 分钟')
  void run(async () => {
    await api('extendOrder', { id: row._id, minutes })
    await changed(row._id, `等待时间已延长 ${minutes} 分钟`)
  })
}
async function requeue() {
  const row = detail.value
  if (!row?.canRequeue) return
  const note = await askReason('改派订单', '改派原因', {
    message: '订单将从当前司机处收回并重新派给其他司机，当前司机会收到通知。',
    danger: true,
    typed: true,
    confirmText: '改派',
  })
  if (!note) return
  void run(async () => {
    await api('requeueOrder', { id: row._id, assignment: row.assignment, reason: note, confirmed: true })
    await changed(row._id, '已收回，正在重新派单')
  })
}
const distance = (m: number) => (m < 1000 ? Math.round(m) + ' 米' : (m / 1000).toFixed(1) + ' 公里')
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
defineExpose({ show })
</script>
<template>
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
        <template v-if="typeof detail.silentMinutes === 'number'">
          <dt>司机定位</dt>
          <dd class="flag">司机定位已中断 {{ detail.silentMinutes }} 分钟</dd>
        </template>
      </dl>
      <section v-if="detail.canAssign || detail.canExtend || detail.canRequeue" class="dispatch-tools">
        <h3>调度处理</h3>
        <div class="tools">
          <button v-if="detail.canAssign" type="button" :disabled="busy" @click="findDrivers">
            指派司机
          </button>
          <form v-if="detail.canExtend" class="tools" @submit.prevent="extend">
            <label class="inline"
              >延长<input
                v-model.number="extension"
                type="number"
                min="1"
                max="15"
                step="1"
                required
                aria-label="延长分钟数"
              />分钟</label
            >
            <button type="submit" :disabled="busy">延长等待</button>
          </form>
          <button v-if="detail.canRequeue" type="button" class="danger" :disabled="busy" @click="requeue">
            改派
          </button>
        </div>
        <form v-if="detail.canAssign && candidates" @submit.prevent="assign">
          <p v-if="!candidates.length">附近暂无空闲的在岗司机。</p>
          <div v-else class="candidates" role="radiogroup" aria-label="可指派的司机">
            <label v-for="c in candidates" :key="c._id"
              ><input v-model="chosen" type="radio" name="candidate" :value="c._id" />{{ c.name }} ·
              {{ c.plate }}<small>距上车点 {{ distance(c.meters) }}</small></label
            >
          </div>
          <button v-if="candidates.length" type="submit" :disabled="busy || !chosen">指派给所选司机</button>
        </form>
      </section>
      <template v-if="detail.fareLines.length">
        <h3>费用明细</h3>
        <ul class="lines">
          <li v-for="(line, i) in detail.fareLines" :key="i">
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
          <polyline
            :points="outline(detail.sensitive.route)"
            fill="none"
            stroke="var(--ink)"
            stroke-width="2"
          />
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
        <p v-if="(detail.silentMinutes ?? 0) >= 10">
          司机定位已中断 {{ detail.silentMinutes }} 分钟。请联系司机和乘客核实后结束，车费按已记录的轨迹计算。
        </p>
        <p v-else>行程已持续超过 4 小时。请联系司机和乘客核实后结束，车费按已记录的轨迹计算。</p>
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
</template>
<style scoped>
.dispatch-tools {
  border-top: 1px solid var(--line);
  margin-top: 16px;
  padding-top: 12px;
}
.dispatch-tools button {
  font-size: 14px;
  font-weight: 550;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--canvas);
  border: 1px solid var(--line);
}
.dispatch-tools button.danger {
  color: var(--danger);
  background: var(--danger-tint);
}
.dispatch-tools .tools {
  margin-bottom: 12px;
}
.inline {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-weight: 400;
}
.inline input {
  width: 72px;
}
.candidates {
  display: grid;
  gap: 8px;
  margin-bottom: 12px;
}
.candidates label {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-weight: 400;
}
.candidates small {
  margin-left: auto;
  color: var(--muted);
}
</style>
