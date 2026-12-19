<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, login, logout, loggedIn, type Row, type Area, type List } from './api'
import { sections, columns, display, statuses, details } from './columns'
const username = ref(''),
  password = ref(''),
  area = ref<Area>('dashboard'),
  busy = ref(false)
const items = ref<Row[]>([]),
  more = ref(false),
  page = ref(0)
const stats = ref<Record<string, number>>({})
const counters = { online: '在线司机', calls: '今日叫车', completed: '今日完成', expired: '今日过期' }
const settings = reactive({
  serviceCity: '',
  radiusMeters: 2500,
  orderTimeoutSeconds: 300,
  announcement: '',
})
const filters = reactive({ date: '', status: '', phone: '', driverId: '' })
let applied = { ...filters }
const dialog = ref<HTMLDialogElement>(),
  detail = ref<Row>(),
  editing = ref(false)
const empty = { _id: '', name: '', phone: '', plate: '', vehicleModel: '' }
const driver = reactive({ ...empty })
const header = computed(() => columns[area.value] || {})
function signOut() {
  logout()
  dialog.value?.close()
  detail.value = undefined
  items.value = []
  area.value = 'dashboard'
  Object.assign(driver, empty)
  Object.assign(filters, { date: '', status: '', phone: '', driverId: '' })
  applied = { ...filters }
}
async function execute(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await task()
  } catch (e) {
    if (!loggedIn()) signOut()
    const msg =
      e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : '无法连接管理服务，请检查网络和配置'
    void MessagePlugin.error(msg)
  } finally {
    busy.value = false
  }
}
async function reload(next = 0) {
  items.value = []
  more.value = false
  if (area.value === 'dashboard') stats.value = await api('dashboard')
  else if (area.value === 'settings') Object.assign(settings, await api('settings'))
  else {
    const list = await api<List>(area.value, { offset: next * 20, filter: applied })
    items.value = list.items
    more.value = list.more
    page.value = next
  }
}
function select(name: Area) {
  void execute(async () => {
    area.value = name
    await reload()
  })
}
function submit() {
  void execute(async () => {
    try {
      await login(username.value, password.value)
    } finally {
      password.value = ''
    }
    await reload()
  })
}
function filter() {
  applied = { ...filters }
  void execute(() => reload())
}
function edit(row?: Row) {
  Object.assign(driver, empty)
  if (row)
    for (const key of Object.keys(empty) as (keyof typeof empty)[]) driver[key] = String(row[key] || '')
  editing.value = true
  detail.value = undefined
  dialog.value?.showModal()
}
function saveDriver() {
  void execute(async () => {
    await api('saveDriver', { id: driver._id, data: driver })
    dialog.value?.close()
    await reload()
    void MessagePlugin.success('司机资料已保存')
  })
}
function change(row: Row) {
  void execute(async () => {
    if (area.value === 'orders') {
      editing.value = false
      detail.value = await api<Row>('orderDetail', { id: row._id })
      dialog.value?.showModal()
      return
    }
    if (!window.confirm('确认' + actionName(row) + '？')) return
    await api(
      area.value === 'drivers'
        ? 'driverStatus'
        : area.value === 'feedback'
          ? 'handleFeedback'
          : 'passengerStatus',
      { id: row._id, enabled: row.status !== 'active' },
    )
    await reload(page.value)
  })
}
function actionName(r: Row) {
  switch (area.value) {
    case 'drivers':
      return r.status === 'active' ? '停用' : '启用'
    case 'passengers':
      return r.status === 'active' ? '封禁' : '解封'
    case 'feedback':
      return r.handled ? '' : '标记处理'
    case 'orders':
      return '详情'
    default:
      return ''
  }
}
function saveSettings() {
  void execute(async () => {
    await api('saveSettings', { data: settings })
    void MessagePlugin.success('平台设置已保存')
  })
}
function download() {
  void execute(async () => {
    const { exportOrders } = await import('./export')
    await exportOrders(applied)
  })
}
</script>
<template>
  <main v-if="!loggedIn()" class="login">
    <form class="card" @submit.prevent="submit">
      <img src="/logo.png" alt="金达莱出行" />
      <h1>金达莱出行</h1>
      <p>运营管理后台</p>
      <label>管理员账号<t-input v-model="username" size="large" placeholder="请输入账号" /></label>
      <label
        >密码<t-input v-model="password" type="password" size="large" placeholder="请输入密码"
      /></label>
      <t-button block type="submit" size="large" :loading="busy">登录</t-button>
    </form>
  </main>
  <div v-else class="layout">
    <aside>
      <div class="identity"><img src="/logo.png" alt="" /><b>金达莱出行</b></div>
      <button
        v-for="(text, key) in sections"
        :key="key"
        :class="{ selected: area === key }"
        :disabled="busy"
        @click="select(key)"
      >
        {{ text }}
      </button>
      <button :disabled="busy" @click="signOut">退出登录</button>
    </aside>
    <main class="work">
      <header>
        <h1>{{ sections[area] }}</h1>
        <div class="tools">
          <t-button variant="outline" :loading="busy" @click="execute(() => reload(page))"
            >刷新</t-button
          >
          <t-button v-if="area === 'drivers'" :disabled="busy" @click="edit()">添加司机</t-button>
          <t-button v-if="area === 'orders'" :disabled="busy" @click="download">导出筛选结果</t-button>
        </div>
      </header>
      <section v-if="area === 'dashboard'" class="stats">
        <article v-for="(text, key) in counters" :key="key" class="card">
          <p>{{ text }}</p>
          <strong>{{ stats[key] ?? '—' }}</strong>
        </article>
      </section>
      <form v-else-if="area === 'settings'" class="card settings" @submit.prevent="saveSettings">
        <label>运营城市<input v-model.trim="settings.serviceCity" required maxlength="40" /></label>
        <label
          >接单半径（米）<input v-model.number="settings.radiusMeters" type="number" required min="1"
        /></label>
        <label
          >等待时限（秒）<input
            v-model.number="settings.orderTimeoutSeconds"
            type="number"
            required
            min="1"
        /></label>
        <label>首页公告<textarea v-model="settings.announcement" maxlength="200" /></label>
        <t-button type="submit" :disabled="busy">保存设置</t-button>
      </form>
      <section v-else class="card records">
        <form v-if="area === 'orders'" class="tools" @submit.prevent="filter">
          <input aria-label="叫车日期" v-model="filters.date" type="date" />
          <select v-model="filters.status" aria-label="订单状态">
            <option value="">全部状态</option>
            <option v-for="(text, key) in statuses" :key="key" :value="key">{{ text }}</option>
          </select>
          <input v-model.trim="filters.driverId" placeholder="司机编号" /><input
            v-model.trim="filters.phone"
            placeholder="乘客手机号"
            maxlength="11"
          />
          <t-button :disabled="busy" type="submit">查询</t-button>
        </form>
        <table>
          <thead>
            <tr>
              <th v-for="(text, key) in header" :key="key">{{ text }}</th>
              <th v-if="area !== 'logs'">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in items" :key="row._id">
              <td v-for="(_, key) in header" :key="key">
                {{ display(row, String(key))
                }}<small v-if="area === 'drivers' && key === 'name'">{{ row._id }}</small>
              </td>
              <td v-if="area !== 'logs'" class="actions">
                <button v-if="area === 'drivers'" :disabled="busy" @click="edit(row)">编辑</button>
                <button v-if="actionName(row)" :disabled="busy" @click="change(row)">
                  {{ actionName(row) }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!items.length" class="empty">{{ busy ? '正在加载…' : '暂无记录' }}</p>
        <footer>
          <button :disabled="!page || busy" @click="execute(() => reload(page - 1))">上一页</button>第
          {{ page + 1 }} 页<button :disabled="!more || busy" @click="execute(() => reload(page + 1))">
            下一页
          </button>
        </footer>
      </section>
    </main>
    <dialog ref="dialog" @close="detail = undefined">
      <header>
        <h2>{{ editing ? (driver._id ? '编辑司机' : '添加司机') : '订单详情' }}</h2>
        <button @click="dialog?.close()">关闭</button>
      </header>
      <form v-if="editing" @submit.prevent="saveDriver">
        <label>姓名<input required v-model.trim="driver.name" maxlength="30" /></label>
        <label
          >手机号<input required v-model.trim="driver.phone" pattern="1[0-9]{10}" maxlength="11"
        /></label>
        <label>车牌号<input required v-model.trim="driver.plate" maxlength="14" /></label>
        <label>车型<input required v-model.trim="driver.vehicleModel" maxlength="50" /></label>
        <t-button type="submit" :loading="busy" block>保存</t-button>
      </form>
      <dl v-else-if="detail">
        <template v-for="(label, key) in details" :key="key"
          ><dt>{{ label }}</dt>
          <dd>{{ display(detail, key) }}</dd></template
        >
      </dl>
    </dialog>
  </div>
</template>
