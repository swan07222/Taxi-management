<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../lib/api'
import { columns, display, faults } from '../lib/columns'
import { confirmOnce, toFen, yuan } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { takeLookup, busy, commit, run } from '../lib/session'
import RecordTable from '../components/RecordTable.vue'

// 工单: complaints and appeals from the Mini Program and tickets staff open from calls.
// Open → assigned (处理中) → resolved with a judgment → closed.
const filters = reactive({ status: '', kind: '' })
let applied = { ...filters }
const { items, more, page, failed, total, reload, load } = usePagedList('tickets', () => applied)
const header = columns.tickets!
onMounted(async () => {
  const id = takeLookup('tickets')
  await reload(0)
  if (id) open(id)
})
function search() {
  applied = { ...filters }
  void reload(0)
}

type History = { at: number; by: string; action: string; note: string }
type Detail = Row & {
  history: History[]
  order: Row | null
  driver: Row | null
  parent: Row | null
  appeal: Row | null
}
const dialog = ref<HTMLDialogElement>()
const detail = ref<Detail>()
const judgment = reactive({ fault: 'none', compensation: '0', deduction: 0, resolution: '', overturn: false })
const closing = ref('')
const editable = computed(() => detail.value && ['open', 'assigned'].includes(String(detail.value.status)))
function open(id: string) {
  void run(async () => {
    detail.value = await api<Detail>('ticketDetail', { id })
    Object.assign(judgment, {
      fault: 'none',
      compensation: '0',
      deduction: 0,
      resolution: '',
      overturn: false,
    })
    closing.value = ''
    if (!dialog.value?.open) dialog.value?.showModal()
  })
}
const act = (id: string, action: string, body: Record<string, unknown>, done: string) =>
  commit(async () => {
    await api(action, { id, ...body })
    void MessagePlugin.success(done)
    await load(page.value)
    detail.value = await api<Detail>('ticketDetail', { id })
  })
function assign() {
  void act(detail.value!._id, 'assignTicket', {}, '已分派给我')
}
async function resolve() {
  const id = detail.value!._id
  const appeal = detail.value?.kind === 'appeal'
  const body = appeal
    ? { overturn: judgment.overturn, resolution: judgment.resolution }
    : {
        fault: judgment.fault,
        compensation: toFen(judgment.compensation || 0),
        deduction: judgment.fault === 'driver' ? Number(judgment.deduction) : 0,
        resolution: judgment.resolution,
      }
  const summary = appeal
    ? judgment.overturn
      ? '申诉成立，将撤销原投诉并退回扣分'
      : '维持原投诉结果'
    : `${faults[judgment.fault]}，补偿 ${judgment.compensation || 0} 元，扣 ${body.deduction} 分`
  if (!(await confirmOnce('确认处理结果：' + summary + '？', { confirmText: '确认处理' }))) return
  void act(id, 'resolveTicket', body, '工单已处理')
}
async function close() {
  const id = detail.value!._id
  const note = closing.value
  if (!(await confirmOnce('关闭后不能再处理，确认关闭？', { danger: true, confirmText: '关闭工单' }))) return
  void act(id, 'closeTicket', { note }, '工单已关闭')
}

// Staff open a ticket for a phone call or a problem they found themselves.
const creator = ref<HTMLDialogElement>()
const draft = reactive({ kind: 'complaint', category: '', content: '', orderId: '' })
function create() {
  void run(async () => {
    await api('saveTicket', { ...draft, orderId: draft.orderId || undefined })
    creator.value?.close()
    Object.assign(draft, { kind: 'complaint', category: '', content: '', orderId: '' })
    void MessagePlugin.success('工单已创建')
    await load(0)
  })
}
const time = (ms: number) => display({ _id: '', createdAt: ms }, 'createdAt')
</script>
<template>
  <header>
    <h1>工单处理</h1>
    <div class="tools">
      <t-button variant="outline" :loading="busy" @click="reload()">刷新</t-button>
      <t-button :disabled="busy" @click="creator?.showModal()">新建工单</t-button>
    </div>
  </header>
  <section class="card records">
    <form class="tools" @submit.prevent="search">
      <select v-model="filters.status" aria-label="状态">
        <option value="">全部状态</option>
        <option value="open">待分派</option>
        <option value="assigned">处理中</option>
        <option value="resolved">已处理</option>
        <option value="closed">已关闭</option>
      </select>
      <select v-model="filters.kind" aria-label="类型">
        <option value="">全部类型</option>
        <option value="complaint">投诉</option>
        <option value="appeal">申诉</option>
        <option value="dispute">纠纷</option>
        <option value="fare">费用异议</option>
        <option value="feedback">意见反馈</option>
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
      @go="reload"
    >
      <template #actions="{ row }">
        <button :disabled="busy" @click="open(row._id)">
          {{ ['open', 'assigned'].includes(String(row.status)) ? '处理' : '查看' }}
        </button>
      </template>
    </RecordTable>
  </section>

  <dialog ref="dialog" @close="detail = undefined">
    <header>
      <h2>{{ detail ? display(detail, 'kind') : '' }}工单</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <template v-if="detail">
      <dl>
        <dt>状态</dt>
        <dd>{{ display(detail, 'status') }}</dd>
        <dt>来源</dt>
        <dd>{{ display(detail, 'fromRole') }} · {{ display(detail, 'createdAt') }}</dd>
        <dt>分类</dt>
        <dd>{{ detail.category }}</dd>
        <dt>内容</dt>
        <dd>{{ detail.content }}</dd>
        <template v-if="detail.order">
          <dt>关联订单</dt>
          <dd>
            {{ detail.order.pickupAddress }} → {{ detail.order.destinationAddress || '—' }}<br />
            {{ display(detail.order, 'status') }} · 车费 {{ yuan(detail.order.fare) }} 元 · 乘客
            {{ detail.order.passengerPhone }}
          </dd>
        </template>
        <template v-if="detail.driver">
          <dt>司机</dt>
          <dd>
            {{ detail.driver.name }} · {{ detail.driver.plate }} · 服务分 {{ detail.driver.score ?? 100 }}
          </dd>
        </template>
        <template v-if="detail.parent">
          <dt>原投诉</dt>
          <dd>
            {{ detail.parent.category }}：{{ detail.parent.content }}（扣
            {{ detail.parent.deduction || 0 }} 分）
          </dd>
        </template>
        <template v-if="detail.resolution">
          <dt>处理结果</dt>
          <dd>
            {{ display(detail, 'fault') }} · 补偿 {{ yuan(detail.compensation) }} 元 · 扣
            {{ detail.deduction || 0 }} 分<br />{{ detail.resolution }}
          </dd>
        </template>
        <template v-if="detail.appeal">
          <dt>司机申诉</dt>
          <dd>
            <a href="#" @click.prevent="open(String(detail.appeal._id))"
              >{{ display(detail.appeal, 'status') }}，查看申诉</a
            >
          </dd>
        </template>
      </dl>
      <h3>处理记录</h3>
      <ul class="lines">
        <li v-for="(h, i) in detail.history" :key="i">
          <span>{{ h.action }}{{ h.note ? '：' + h.note : '' }}</span
          ><small>{{ time(h.at) }}</small>
        </li>
      </ul>
      <template v-if="editable">
        <div v-if="detail.status === 'open'" class="tools">
          <button :disabled="busy" @click="assign">分派给我</button>
        </div>
        <form @submit.prevent="resolve">
          <template v-if="detail.kind === 'appeal'">
            <div class="checks">
              <label><input v-model="judgment.overturn" type="radio" :value="false" />维持原判</label>
              <label
                ><input v-model="judgment.overturn" type="radio" :value="true" />申诉成立，撤销扣分</label
              >
            </div>
          </template>
          <div v-else class="grid-form">
            <label
              >责任方<select v-model="judgment.fault">
                <option v-for="(text, key) in faults" :key="key" :value="key">{{ text }}</option>
              </select></label
            >
            <label
              >补偿乘客（元）<input
                v-model="judgment.compensation"
                type="number"
                min="0"
                max="1000"
                step="0.01"
            /></label>
            <label v-if="judgment.fault === 'driver'"
              >扣服务分<input v-model.number="judgment.deduction" type="number" min="0" max="20"
            /></label>
          </div>
          <label>处理说明<textarea v-model.trim="judgment.resolution" required maxlength="200" /></label>
          <p>
            处理结果会告知投诉人；司机责任的扣分计入服务分，司机可在 7
            天内申诉。乘客责任计入乘客的被投诉次数。
          </p>
          <t-button type="submit" :disabled="busy || !judgment.resolution">提交处理结果</t-button>
        </form>
      </template>
      <form v-if="detail.status !== 'closed'" @submit.prevent="close">
        <input v-model.trim="closing" required maxlength="100" placeholder="关闭原因" aria-label="关闭原因" />
        <button :disabled="busy || !closing" type="submit">关闭工单</button>
      </form>
    </template>
  </dialog>

  <dialog ref="creator">
    <header>
      <h2>新建工单</h2>
      <button @click="creator?.close()">关闭</button>
    </header>
    <form @submit.prevent="create">
      <label
        >类型<select v-model="draft.kind">
          <option value="complaint">投诉</option>
          <option value="dispute">纠纷</option>
          <option value="fare">费用异议</option>
          <option value="feedback">意见反馈</option>
        </select></label
      >
      <label
        >分类<input v-model.trim="draft.category" required maxlength="20" placeholder="如：服务态度"
      /></label>
      <label>订单编号（可选）<input v-model.trim="draft.orderId" maxlength="100" /></label>
      <label>内容<textarea v-model.trim="draft.content" required maxlength="500" /></label>
      <t-button type="submit" :loading="busy" block>创建并由我处理</t-button>
    </form>
  </dialog>
</template>
