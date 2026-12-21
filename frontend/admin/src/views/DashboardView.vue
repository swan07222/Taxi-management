<script setup lang="ts">
import { api, can, type List, type Row } from '../api'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ArrowRightIcon, RefreshIcon, TaskTimeIcon } from 'tdesign-icons-vue-next'
import { beijingTime, display } from '../columns'
import { busy, run, sos, counts, countFailed } from '../session'
import HolidayScene from '../components/HolidayScene.vue'
const stats = ref<Record<string, number | null>>({})
const current = {
  available: '可接单司机',
  waiting: '正在等待接单',
  longestWaitSeconds: '最长等单时间',
}
const totals = { calls: '叫车', completed: '完成', expired: '无人接单', cancelled: '已取消' }
const rates = { acceptanceRate: '接单率', cancellationRate: '取消率', complaintRate: '投诉率' }
const monitor = { delayed: '通知积压超过 1 分钟', expiryBacklog: '逾期未关闭超过 1 分钟' }
function queueCount(key: 'pending' | 'alerts' | 'sos') {
  if (!counts.value) return '—'
  return counts.value[key].toLocaleString('zh-CN') + (countFailed.value ? '（上次）' : '')
}
function value(key: string) {
  const number = stats.value[key]
  if (number == null) return '—'
  if (key.endsWith('Seconds')) return number + ' 秒'
  if (key.endsWith('Rate')) return number + '%'
  return number.toLocaleString('zh-CN')
}
// Compare like-for-like totals through the same time of day in Beijing.
const maximum = computed(() =>
  Math.max(1, ...Object.keys(totals).flatMap((k) => [stats.value[k] ?? 0, stats.value['prior' + k] ?? 0])),
)
const availability = computed(() => {
  const { online, available } = stats.value
  return online && available != null ? Math.min(100, (100 * available) / online) : 0
})
const recent = ref<Row[]>([])
const recentError = ref(false)
const recentLoading = ref(false)
async function loadRecent() {
  if (!can('orders') || recentLoading.value) return
  recentLoading.value = true
  try {
    const list = await api<List>('orders', { offset: 0, filter: {} })
    recent.value = list.items.slice(0, 5)
    recentError.value = false
  } catch {
    recentError.value = true
  } finally {
    recentLoading.value = false
  }
}
const updated = ref('')
const stale = ref(false)
const load = () =>
  run(async () => {
    try {
      stats.value = await api('dashboard')
      updated.value = beijingTime(Date.now())
      stale.value = false
      void loadRecent()
    } catch (error) {
      stale.value = true
      throw error
    }
  })
function refresh() {
  if (!document.hidden) void load()
}
let timer: number
onMounted(() => {
  refresh()
  timer = window.setInterval(refresh, 30000)
  document.addEventListener('visibilitychange', refresh)
})
onUnmounted(() => {
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', refresh)
})
</script>
<template>
  <header>
    <div>
      <div class="overview-title">
        <h1>运营概况</h1>
        <HolidayScene v-if="!stale" variant="dashboard" />
      </div>
      <p v-if="updated" class="timestamp">北京时间 {{ updated }} 更新 · 每 30 秒自动刷新</p>
    </div>
    <t-button variant="outline" :loading="busy" @click="load"
      ><RefreshIcon v-if="!busy" aria-hidden="true" />刷新</t-button
    >
  </header>
  <p v-if="stale" role="alert">更新失败，数据可能已过时。系统将自动重试。</p>
  <p v-if="stats.waiting && stats.available === 0" role="alert">有乘客正在等车，目前没有可接单司机。</p>
  <p role="alert" v-if="stats.delayed || stats.expiryBacklog">
    后台任务有积压，请检查定时任务和消息发送日志。
  </p>
  <section v-if="can('orders') || can('tickets') || can('alerts')" class="card panel">
    <div class="shortcuts">
      <router-link v-if="can('orders')" to="/orders?status=overdue">
        <TaskTimeIcon aria-hidden="true" />接驾超时待核实
        <b :class="{ danger: stats.overdue }">{{ value('overdue') }}</b><small
          v-if="stats.overdue"
          class="danger-flag"
          >需处理</small
        ><ArrowRightIcon aria-hidden="true" />
      </router-link>
      <router-link v-if="can('tickets')" to="/tickets">
        <TaskTimeIcon aria-hidden="true" />待处理工单 <b>{{ value('openTickets') }}</b><ArrowRightIcon
          aria-hidden="true"
        />
      </router-link>
      <router-link v-if="can('alerts')" to="/alerts">
        <TaskTimeIcon aria-hidden="true" />异常提醒
        <b :class="{ danger: counts?.alerts }">{{ queueCount('alerts') }}</b><small
          v-if="counts?.alerts"
          class="danger-flag"
          >需处理</small
        ><ArrowRightIcon aria-hidden="true" />
      </router-link>
    </div>
  </section>
  <section class="metrics live queue" aria-label="运营摘要">
    <div class="metric featured">
      <p>今日叫车</p>
      <strong>{{ value('calls') }}</strong>
    </div>
    <div class="metric">
      <p>在线司机</p>
      <strong>{{ value('online') }}</strong>
    </div>
    <router-link v-if="can('applications')" class="metric" to="/applications"
      ><p>待审核司机</p>
      <b>{{ queueCount('pending') }}</b></router-link
    >
    <div v-else class="metric">
      <p>可接单司机</p>
      <strong>{{ value('available') }}</strong>
    </div>
    <router-link v-if="can('alerts')" class="metric" to="/alerts?kind=sos"
      ><p>紧急求助待处理</p>
      <b :class="{ alert: sos }">{{ queueCount('sos') }}</b></router-link
    >
    <div v-else class="metric">
      <p>正在等待接单</p>
      <strong>{{ value('waiting') }}</strong>
    </div>
  </section>
  <div class="overview-grid">
    <section class="card panel summary">
      <div class="heading">
        <h2>今日订单</h2>
        <router-link v-if="can('orders')" to="/orders"
          >叫车订单<ArrowRightIcon aria-hidden="true"
        /></router-link>
      </div>
      <div class="comparisons">
        <div v-for="(label, key) in totals" :key="key">
          <p>{{ label }}</p>
          <strong>{{ value(key) }}</strong>
          <div class="chart" aria-hidden="true">
            <div
              class="yesterday"
              :style="{ height: (100 * (stats['prior' + key] ?? 0)) / maximum + '%' }"
            ></div>
            <div :style="{ height: (100 * (stats[key] ?? 0)) / maximum + '%' }"></div>
          </div>
          <small>昨日同期 {{ value('prior' + key) }}</small>
        </div>
      </div>
    </section>
    <section class="card panel capacity">
      <div class="heading">
        <h2>当前运力</h2>
        <router-link v-if="can('dispatch')" to="/dispatch"
          >实时调度<ArrowRightIcon aria-hidden="true"
        /></router-link>
      </div>
      <p v-if="stats.online && stats.available != null">
        可接单占比<b>{{ Math.round(availability) }}%</b>
      </p>
      <div class="track" v-if="stats.online && stats.available != null" aria-hidden="true">
        <div :style="{ width: availability + '%' }"></div>
      </div>
      <p v-for="(label, key) in current" :key="key">
        {{ label }}<b>{{ value(key) }}</b>
      </p>
    </section>
  </div>
  <section v-if="can('orders')" class="card records latest">
    <div class="heading">
      <h2>最新订单</h2>
      <router-link to="/orders">全部订单<ArrowRightIcon aria-hidden="true" /></router-link>
    </div>
    <p v-if="recentError" role="alert">订单更新失败 <button @click="loadRecent">重试</button></p>
    <p v-else-if="!recent.length" class="no-orders">{{ recentLoading ? '正在加载…' : '暂无订单' }}</p>
    <table v-else>
      <thead>
        <tr>
          <th>叫车时间</th>
          <th>上车点</th>
          <th>目的地</th>
          <th>状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in recent" :key="item._id">
          <td data-label="叫车时间">{{ display(item, 'createdAt') }}</td>
          <td data-label="上车点">{{ display(item, 'pickupAddress') }}</td>
          <td data-label="目的地">{{ display(item, 'destinationAddress') }}</td>
          <td data-label="状态">
            <span :class="['pill', 'pill-' + item.status]">{{ display(item, 'status') }}</span>
          </td>
          <td data-label="操作">
            <router-link :to="{ path: '/orders', query: { id: item._id } }">查看</router-link>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
  <section class="card panel">
    <h2>服务质量</h2>
    <div class="quality">
      <div v-for="(label, key) in rates" :key="key">
        <p>
          {{ label }}<b>{{ value(key) }}</b>
        </p>
        <div class="track" :class="key" aria-hidden="true">
          <div :style="{ width: (stats[key] ?? 0) + '%' }"></div>
        </div>
      </div>
      <p>
        平均接单时间<b>{{ value('acceptanceSeconds') }}</b>
      </p>
    </div>
  </section>
  <section class="card panel monitor">
    <h2>运行监控</h2>
    <p v-for="(label, key) in monitor" :key="key" :class="{ alert: stats[key] }">
      {{ label }}<b>{{ value(key) }}</b>
    </p>
  </section>
  <p class="note">
    按北京时间统计。接单率为今日叫车中曾被接单的比例。投诉率为今日投诉数占今日叫车数的比例。平均接单时间仅统计今日发起且已被司机接过的叫车。
  </p>
</template>
<style scoped>
header .t-icon {
  margin-right: 6px;
}
header > div {
  flex: 1;
}
.overview-title {
  display: flex;
  align-items: center;
  gap: 12px;
  position: relative;
  container-type: inline-size;
}
.panel {
  padding: 18px 24px 0;
  margin-bottom: 16px;
}
.heading,
a,
.quality p,
.monitor p,
.shortcuts {
  display: flex;
  align-items: center;
  gap: 8px;
}
.heading,
.quality p,
.monitor p {
  justify-content: space-between;
}
a {
  text-decoration: none;
  font-weight: 550;
  font-size: 14px;
}
a:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}
a .t-icon {
  font-size: 18px;
}
.metrics,
.comparisons {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin: 16px 0;
}
.metric {
  display: block;
  background: white;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px 20px;
}
.featured {
  background: #ffda57;
  border-color: #ffda57;
}
.featured p {
  color: #433813;
}
.metric b,
.metric strong,
.comparisons strong {
  display: block;
  font-size: 30px;
  line-height: 1.25;
  margin-top: 5px;
  overflow-wrap: anywhere;
}
.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
  gap: 16px;
}
.overview-grid .card {
  margin-top: 0;
}
.comparisons {
  text-align: center;
  gap: 6px;
}
.comparisons strong {
  font-size: 20px;
}
.chart {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 5px;
  height: 88px;
  margin: 8px 0;
  border-bottom: 1px solid var(--line);
}
.chart div {
  width: 23%;
  background: var(--taxi);
  border-radius: 5px 5px 0 0;
}
.chart .yesterday {
  background: #a7b8cd;
}
.capacity p {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin: 12px 0;
}
.capacity .track {
  height: 12px;
  margin: 12px 0;
  background: #e3e9f0;
}
.capacity .track div {
  background: var(--success);
}
.latest {
  min-height: 0;
  margin-bottom: 16px;
}
.latest .heading,
.no-orders {
  padding: 14px 20px;
}
.latest a,
.heading a {
  color: var(--link);
}
.heading h2 {
  margin-bottom: 0;
}
.shortcuts {
  gap: 8px 20px;
  flex-wrap: wrap;
  padding-bottom: 14px;
}
.shortcuts a {
  flex: 1 0 auto;
  min-height: 38px;
}

.panel:has(.shortcuts) {
  padding-top: 14px;
}

.shortcuts b {
  margin-left: auto;
  font-size: 18px;
}
.quality,
.monitor {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: baseline;
  padding: 16px 24px;
  gap: 16px 32px;
}
.quality {
  border-top: 1px solid var(--line);
  padding-inline: 0;
}
p {
  font-size: 14px;
}
p b {
  color: var(--ink);
  font-size: 18px;
}
.track {
  margin-top: 6px;
  height: 6px;
  border-radius: 3px;
  overflow: hidden;
  background: #edf0f4;
}
.track div {
  height: 100%;
  background: var(--taxi);
}
.cancellationRate div {
  background: #676760;
}
.monitor {
  grid-template-columns: 1fr 2fr 2fr;
  align-items: center;
}
.monitor p {
  border-left: 1px solid var(--line);
  padding-left: 24px;
}
.alert,
.alert b {
  color: var(--danger);
}
.note {
  font-size: 14px;
}
@media (max-width: 760px), (min-width: 861px) and (max-width: 950px) {
  .panel {
    padding: 16px 16px 0;
  }
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px 0;
    margin-block: 16px;
  }
  .metric {
    padding: 12px;
  }
  .metrics {
    gap: 10px;
  }
  .overview-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
  .comparisons {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .capacity {
    padding-bottom: 8px;
  }
  .metrics b,
  .metrics strong {
    font-size: 26px;
  }
  .shortcuts,
  .quality,
  .monitor {
    display: grid;
    grid-template-columns: 1fr;
    gap: 0;
  }
  .shortcuts a {
    min-height: 46px;
  }
  .shortcuts a:first-child {
    padding: 0;
    border-bottom: 1px solid var(--line);
  }
  .quality,
  .monitor {
    gap: 12px;
    padding-bottom: 16px;
  }
  .monitor p {
    padding: 0;
    border: 0;
  }
}
</style>
