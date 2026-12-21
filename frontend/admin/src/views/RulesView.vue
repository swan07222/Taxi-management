<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api } from '../api'
import { confirmOnce, toFen } from '../confirm'
import { useRead } from '../read'
import ReadState from '../components/ReadState.vue'
import { busy, run } from '../session'

// 派单与计价: how calls reach drivers, and the fare rule. Areas can override both (区域与地图).
type Rules = {
  dispatch: {
    mode: 'grab' | 'assign'
    assignSeconds: number
    weights: { distance: number; score: number; idle: number }
  }
  fare: Record<string, number>
  hotline: string
  faq: { q: string; a: string }[]
}
const dispatch = reactive({
  mode: 'grab',
  assignSeconds: 20,
  weights: { distance: 0.6, score: 0.3, idle: 0.1 },
})
// Amounts shown in yuan; the service stores fen.
const money = ['base', 'perKm', 'perMinute', 'waitPerMinute'] as const
const fare = reactive<Record<string, number | string>>({})
const fareLabels: Record<string, string> = {
  base: '起步价（元）',
  baseMeters: '起步里程（米）',
  perKm: '里程费（元/公里）',
  perMinute: '时长费（元/分钟）',
  freeWaitMinutes: '免费等候（分钟）',
  waitPerMinute: '等候费（元/分钟）',
  nightStartHour: '夜间开始（时）',
  nightEndHour: '夜间结束（时）',
  nightPercent: '夜间附加（%）',
}
const hotline = ref('')
const faq = ref<{ q: string; a: string }[]>([])
const saved = ref<Record<string, string>>({})
function fields() {
  const result: Record<string, string> = {
    派单方式: dispatch.mode === 'grab' ? '抢单' : '指派',
    指派等待: String(dispatch.assignSeconds) + ' 秒',
    距离权重: String(dispatch.weights.distance),
    服务分权重: String(dispatch.weights.score),
    空驶时长权重: String(dispatch.weights.idle),
    客服电话: hotline.value || '未设置',
    常见问题: JSON.stringify(faq.value),
  }
  for (const [key, label] of Object.entries(fareLabels))
    result[label] = (money as readonly string[]).includes(key)
      ? Number(fare[key]).toFixed(2)
      : String(fare[key])
  return result
}
const { state, load } = useRead(async () => {
  const r = await api<Rules>('rules')
  Object.assign(dispatch, r.dispatch)
  for (const [k, v] of Object.entries(r.fare))
    fare[k] = (money as readonly string[]).includes(k) ? (v / 100).toFixed(2) : v
  hotline.value = r.hotline
  faq.value = r.faq
  saved.value = fields()
})
function retry() {
  void run(load)
}
onMounted(retry)
async function save() {
  if (state.value !== 'ready' || busy.value) return
  const submitted = fields()
  const changes = Object.entries(submitted)
    .filter(([k, v]) => saved.value[k] !== v)
    .map(([k, v]) => (k === '常见问题' ? '常见问题已修改' : k + '：' + saved.value[k] + ' → ' + v))
  if (!changes.length) return void MessagePlugin.info('规则没有变化')
  const fen = Object.fromEntries(
    Object.entries(fare).map(([k, v]) => [
      k,
      (money as readonly string[]).includes(k) ? toFen(v) : Number(v),
    ]),
  )
  if (
    !(await confirmOnce(
      changes.join('\n') + '\n保存后新叫车立即按新规则派单和计价，进行中的行程不受影响。确认保存？',
      {
        confirmText: '保存',
      },
    ))
  )
    return
  void run(async () => {
    await api('saveRules', { data: { dispatch, fare: fen, hotline: hotline.value, faq: faq.value } })
    saved.value = submitted
    void MessagePlugin.success('派单与计价规则已保存')
  })
}
</script>
<template>
  <header><h1>派单与计价</h1></header>
  <ReadState :state="state" label="派单与计价规则" @retry="retry" />
  <form v-if="state === 'ready'" @submit.prevent="save">
    <fieldset class="edit-fields" :disabled="busy">
      <section class="card settings">
        <h2>派单方式</h2>
        <div class="checks">
          <label
            ><input
              v-model="dispatch.mode"
              type="radio"
              value="grab"
            />抢单：附近司机都能在订单大厅看到并抢单</label
          >
          <label
            ><input
              v-model="dispatch.mode"
              type="radio"
              value="assign"
            />指派：系统按下面的权重逐个指派给最合适的司机</label
          >
        </div>
        <div class="grid-form">
          <label
            >指派等待（秒）<input
              v-model.number="dispatch.assignSeconds"
              type="number"
              min="5"
              max="300"
              required
          /></label>
          <label
            >距离权重<input
              v-model.number="dispatch.weights.distance"
              type="number"
              min="0"
              max="10"
              step="0.1"
              required
          /></label>
          <label
            >服务分权重<input
              v-model.number="dispatch.weights.score"
              type="number"
              min="0"
              max="10"
              step="0.1"
              required
          /></label>
          <label
            >空驶时长权重<input
              v-model.number="dispatch.weights.idle"
              type="number"
              min="0"
              max="10"
              step="0.1"
              required
          /></label>
        </div>
        <p>
          指派司机拒单或超时未应答时，订单自动转给下一位司机；全部司机都拒绝后回到订单大厅。拒单和超时计入接单率。
        </p>
      </section>
      <section class="card settings">
        <h2>计价规则</h2>
        <div class="grid-form">
          <label v-for="(text, key) in fareLabels" :key="key"
            >{{ text
            }}<input
              v-model="fare[key]"
              type="number"
              min="0"
              :step="money.includes(key as never) ? '0.01' : '1'"
              required
          /></label>
        </div>
        <p>
          车费 = 起步价 + 超出起步里程的里程费 + 时长费 + 超出免费时间的等候费 + 夜间附加 +
          司机填写的附加费（过路费、停车费等）。
        </p>
      </section>
      <section class="card settings">
        <h2>客服与帮助</h2>
        <label>客服电话<input v-model.trim="hotline" maxlength="20" placeholder="如 0433-1234567" /></label>
        <div v-for="(item, i) in faq" :key="i" class="grid-form">
          <label>问题<input v-model.trim="item.q" required maxlength="60" /></label>
          <label>回答<textarea v-model.trim="item.a" required maxlength="300" /></label>
          <button type="button" class="danger" @click="faq.splice(i, 1)">删除</button>
        </div>
        <button type="button" :disabled="faq.length >= 20" @click="faq.push({ q: '', a: '' })">
          添加常见问题
        </button>
        <p>不填写常见问题时，小程序显示内置的问题。</p>
      </section>
    </fieldset>
    <p><t-button type="submit" :disabled="busy">保存规则</t-button></p>
  </form>
</template>
