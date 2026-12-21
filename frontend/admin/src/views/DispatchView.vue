<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { can, api, loggedIn } from '../api'
import { beijingTime as time } from '../columns'
import { signOut } from '../session'
import {
  cluster,
  colors,
  labels,
  frame,
  normalize,
  streetMap,
  loadMap,
  type Snapshot,
  type Kind,
} from '../dispatch'
import DispatchList from '../components/DispatchList.vue'
import DispatchSketch from '../components/DispatchSketch.vue'

const key = import.meta.env.VITE_TENCENT_MAP_KEY
const data = ref<Snapshot>(),
  filter = ref<Kind | ''>(''),
  selected = ref(-1),
  loading = ref(false),
  error = ref(false)
const street = ref<HTMLElement>(),
  ready = ref(false),
  mapError = ref(false)
const scoped = ref(false)
const groupPoints = ref(true)
const rawPoints = computed(
  () => data.value?.points.filter((p) => !filter.value || p.kind === filter.value) ?? [],
)
const points = computed(() =>
  groupPoints.value && rawPoints.value.length > 30 ? cluster(rawPoints.value) : rawPoints.value,
)
const plotted = computed(() => (points.value.length ? frame(points.value).positions : []))
let map: ReturnType<typeof streetMap> | undefined,
  disposed = false,
  timer = 0,
  revision = 0

function choose(i: number) {
  if (!points.value[i]) return
  selected.value = i
  map?.focus(points.value[i])
  document.getElementById('point-' + i)?.scrollIntoView({ block: 'nearest' })
}
async function render(fit: boolean) {
  const id = ++revision
  selected.value = -1
  if (!key || mapError.value) return
  if (!points.value.length) {
    map?.update([])
    return
  }
  try {
    const sdk = await loadMap(key)
    if (disposed || id !== revision) return
    ready.value = true
    await nextTick()
    if (disposed || id !== revision || !street.value) return
    if (!map) {
      map = streetMap(sdk, street.value, points.value[0], choose)
      fit = true
    }
    map.update(points.value)
    if (fit) map.fit(points.value)
  } catch {
    if (disposed || id !== revision) return
    mapError.value = true
    ready.value = false
    map?.destroy()
    map = undefined
  }
}
watch([filter, groupPoints], () => void render(!scoped.value))
async function zoomQuery() {
  if (!map || loading.value) return
  scoped.value = !scoped.value
  await refresh()
  if (!scoped.value && points.value.length) map?.fit(points.value)
}
async function refresh() {
  if (loading.value || disposed || document.hidden) return
  loading.value = true
  try {
    const next = await api<Snapshot>('dispatch', scoped.value && map ? { bounds: map.bounds() } : {})
    if (disposed || !loggedIn()) return
    const fit = !scoped.value && (!points.value.length || error.value)
    data.value = normalize(next)
    error.value = false
    void render(fit)
  } catch {
    if (disposed) return
    if (!loggedIn()) return signOut()
    error.value = true
    data.value = undefined
    void render(false)
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  void refresh()
  timer = window.setInterval(refresh, 15000)
  document.addEventListener('visibilitychange', refresh)
})
onUnmounted(() => {
  disposed = true
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', refresh)
  map?.destroy()
})
</script>
<template>
  <header>
    <div>
      <h1>实时调度</h1>
      <p>
        每 15 秒刷新 <span v-if="data">· 北京时间 {{ time(data.now) }} 更新</span>
      </p>
    </div>
    <button class="area-filter" v-if="ready" :disabled="loading" @click="zoomQuery">
      {{ scoped ? '恢复全区' : '仅查当前地图范围' }}
    </button>
    <t-button variant="outline" :loading="loading" @click="refresh">刷新</t-button>
  </header>
  <div v-if="can('alerts') || can('orders')" class="tools">
    <strong>待核实</strong>
    <router-link v-if="can('orders')" to="/orders?status=overdue">接驾超时</router-link>
    <router-link v-if="can('alerts')" to="/alerts?kind=silent">定位中断</router-link>
    <router-link v-if="can('alerts')" to="/alerts?kind=longStop">长时间停留</router-link>
    <router-link v-if="can('alerts')" to="/alerts?kind=sos">紧急求助</router-link>
  </div>
  <p v-if="error" role="alert">暂时无法更新位置，已隐藏旧数据。请检查网络或重新刷新。</p>
  <p v-if="scoped && !points.length && !error">当前地图范围内暂无位置，请移动地图后刷新。</p>
  <p v-if="data?.truncated">仅展示最近更新的 99 台车辆和最新的 99 个进行中订单。</p>
  <p v-if="data?.missing">有 {{ data.missing }} 个位置不可用。</p>
  <div class="tools legend" role="group" aria-label="筛选位置">
    <button v-if="rawPoints.length > 30" :aria-pressed="groupPoints" @click="groupPoints = !groupPoints">
      {{ groupPoints ? '展开查看' : '合并相邻位置' }}
    </button>
    <button :aria-pressed="!filter" @click="filter = ''">全部 {{ data?.points.length ?? 0 }}</button>
    <button
      v-for="(label, k) in labels"
      :key="k"
      :aria-pressed="filter === k"
      @click="filter = filter === k ? '' : k"
    >
      <i :style="{ background: colors[k] }" />{{ label }}
      {{ data?.points.filter((p) => p.kind === k).length ?? 0 }}
    </button>
  </div>
  <section class="board card">
    <div class="viewport">
      <div v-show="ready && (points.length || scoped)" ref="street" class="street"></div>
      <button v-if="ready && points.length" class="reset" @click="map?.fit(points)">查看全部位置</button>
      <div v-if="!points.length && !scoped" class="empty">
        {{ error ? '等待重新连接' : loading ? '正在获取位置…' : '当前没有符合条件的位置' }}
      </div>
      <template v-else-if="!ready && points.length">
        <p class="caption">
          位置示意图 · 北向上 · {{ mapError ? '底图加载失败' : key ? '正在加载底图' : '未配置街道底图' }}
        </p>
        <DispatchSketch :points="points" :plotted="plotted" :selected="selected" @choose="choose" />
      </template>
    </div>
    <DispatchList
      :points="points"
      :selected="selected"
      :disconnected="data?.disconnected ?? []"
      @choose="choose"
    />
  </section>
</template>
<style scoped>
.legend {
  margin: 0 0 16px;
  gap: 8px;
}
.legend button,
.reset,
.area-filter {
  background: white;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 13px;
  font-size: 14px;
}
.legend button[aria-pressed='true'] {
  border-color: var(--taxi);
  background: var(--taxi);
  font-weight: 650;
}
i {
  display: inline-block;
  border-radius: 50%;
  width: 10px;
  height: 10px;
  margin-right: 6px;
}
.board {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(250px, 23vw, 340px);
  padding: 0;
  overflow: hidden;
}
.viewport {
  position: relative;
  min-height: clamp(420px, 60vh, 760px);
  background: #eef2f6;
  overflow: hidden;
  display: grid;
  place-items: center;
}
.street {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.caption,
.reset {
  position: absolute;
  z-index: 1;
  top: 12px;
  left: 12px;
  padding: 6px 10px;
  background: white;
  border-radius: 6px;
  font-size: 13px;
}
.caption {
  pointer-events: none;
}
@media (max-width: 980px) {
  .board.card {
    grid-template-columns: minmax(0, 1fr);
    padding: 0;
  }
  .viewport {
    min-height: clamp(250px, 50vw, 400px);
  }
  .legend button {
    flex: auto;
    min-height: 42px;
    padding: 6px 10px;
  }
  .caption {
    font-size: 12px;
    left: 6px;
    top: 6px;
  }
  header > div {
    flex: 1 1 180px;
  }
}
@media (max-width: 620px) {
  .legend {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .legend button {
    padding: 6px 0;
  }
}
</style>
