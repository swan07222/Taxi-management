<script setup lang="ts">
import { api, can } from '../api'
import { onMounted, onUnmounted, ref } from 'vue'
import {
  ArrowRightIcon,
  ErrorTriangleIcon,
  RefreshIcon,
  UserCheckedIcon,
  TaskTimeIcon,
} from 'tdesign-icons-vue-next'
import { beijingTime } from '../columns'
import { busy, run, sos, counts, countFailed } from '../session'
import HolidayScene from '../components/HolidayScene.vue'
const stats = ref<Record<string, number | null>>({})
const current = {
  online: '在线司机',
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
const updated = ref('')
const stale = ref(false)
const load = () =>
  run(async () => {
    try {
      stats.value = await api('dashboard')
      updated.value = beijingTime(Date.now())
      stale.value = false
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
  <section class="card panel">
    <div class="heading">
      <h2>当前运力</h2>
      <router-link v-if="can('dispatch')" to="/dispatch"
        >实时调度<ArrowRightIcon aria-hidden="true"
      /></router-link>
    </div>
    <div class="metrics live">
      <div v-for="(label, key) in current" :key="key">
        <p>{{ label }}</p>
        <strong>{{ value(key) }}</strong>
      </div>
    </div>
    <div class="queue">
      <router-link v-if="can('alerts')" to="/alerts?kind=sos" :class="{ alert: sos }">
        <ErrorTriangleIcon aria-hidden="true" />紧急求助待处理 <b>{{ queueCount('sos') }}</b><ArrowRightIcon
          aria-hidden="true"
        />
      </router-link>
      <router-link v-if="can('applications')" to="/applications">
        <UserCheckedIcon aria-hidden="true" />待审核司机 <b>{{ queueCount('pending') }}</b><ArrowRightIcon
          aria-hidden="true"
        />
      </router-link>
      <router-link v-if="can('orders')" to="/orders?status=overdue">
        <TaskTimeIcon aria-hidden="true" />接驾超时待核实
        <b :class="{ danger: stats.overdue }">{{ value('overdue') }}</b><ArrowRightIcon aria-hidden="true" />
      </router-link>
      <router-link v-if="can('tickets')" to="/tickets">
        <TaskTimeIcon aria-hidden="true" />待处理工单 <b>{{ value('openTickets') }}</b><ArrowRightIcon
          aria-hidden="true"
        />
      </router-link>
      <router-link v-if="can('alerts')" to="/alerts">
        <TaskTimeIcon aria-hidden="true" />异常提醒
        <b :class="{ danger: counts?.alerts }">{{ queueCount('alerts') }}</b><ArrowRightIcon
          aria-hidden="true"
        />
      </router-link>
    </div>
  </section>
  <section class="card panel">
    <div class="heading">
      <h2>今日订单</h2>
      <router-link v-if="can('orders')" to="/orders"
        >叫车订单<ArrowRightIcon aria-hidden="true"
      /></router-link>
    </div>
    <div class="metrics">
      <div v-for="(label, key) in totals" :key="key">
        <p>{{ label }}</p>
        <strong>{{ value(key) }}</strong>
        <small>昨日同期 {{ value('prior' + key) }}</small>
      </div>
    </div>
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
.queue {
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
.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin: 20px 0;
}
.metrics > div + div {
  padding-left: clamp(16px, 2.6vw, 56px);
  border-left: 1px solid var(--line);
}
.metrics strong {
  display: block;
  font-size: 28px;
  line-height: 1.25;
  margin-top: 5px;
  overflow-wrap: anywhere;
}
.live strong {
  font-size: 36px;
}
.queue {
  border-top: 1px solid var(--line);
  gap: 32px;
}
.queue a {
  flex: 1;
  min-height: 56px;
}
.queue a:first-child {
  padding-right: 12px;
}
.queue b {
  margin-left: auto;
  font-size: 18px;
}
.quality,
.monitor {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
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
  background: #eeeee9;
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
  font-size: 13px;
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
  .metrics > div:nth-child(odd) {
    padding-left: 0;
    border: 0;
  }
  .metrics strong {
    font-size: 26px;
  }
  .queue,
  .quality,
  .monitor {
    display: grid;
    grid-template-columns: 1fr;
    gap: 0;
  }
  .queue a {
    min-height: 46px;
  }
  .queue a:first-child {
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
