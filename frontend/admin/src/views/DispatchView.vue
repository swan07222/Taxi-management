<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { api, loggedIn } from '../api'
import { beijingTime as time } from '../columns'
import { signOut } from '../session'
import { cluster, colors, labels, frame, streetMap, loadMap, type Snapshot, type Kind } from '../dispatch'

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
    data.value = next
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
        <svg viewBox="0 0 900 600" aria-label="车辆与上车点相对位置">
          <g
            v-for="(pos, i) in plotted"
            :key="i"
            :transform="'translate(' + pos.x + ' ' + pos.y + ')'"
            role="button"
            tabindex="0"
            :aria-label="i + 1 + ' · ' + points[i].label"
            :aria-pressed="selected === i"
            @keydown.enter.prevent="choose(i)"
            @keydown.space.prevent="choose(i)"
            @click="choose(i)"
          >
            <circle
              :r="selected === i ? 23 : 17"
              :fill="colors[points[i].kind]"
              stroke="white"
              stroke-width="3"
            />
            <text dy=".35em" text-anchor="middle" fill="white">{{ i + 1 }}</text>
          </g>
        </svg>
      </template>
    </div>
    <aside class="rows" aria-label="位置列表">
      <button
        v-for="(point, i) in points"
        :key="i"
        :id="'point-' + i"
        :aria-pressed="selected === i"
        @click="choose(i)"
      >
        <span class="point-id" :style="{ background: colors[point.kind] }">{{ i + 1 }}</span>{{
          labels[point.kind]
        }}
        <time>{{ time(point.time) }}</time><b>{{ point.label }}</b>
      </button>
      <p v-if="data?.disconnected.length">近 10 分钟失联车辆</p>
      <p v-for="d in data?.disconnected" :key="d.plate">{{ d.plate }} · {{ time(d.lastSeenAt) }} 最后在线</p>
    </aside>
  </section>
</template>
<style scoped>
.legend {
  margin: 0 0 16px;
  gap: 8px;
}
.legend button,
.rows button,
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
  grid-template-columns: minmax(0, 1fr) 264px;
  padding: 0;
  overflow: hidden;
}
.viewport {
  position: relative;
  min-height: 420px;
  background: #f1f1ed;
  overflow: hidden;
  display: grid;
  place-items: center;
}
.street,
svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
svg {
  background-image:
    linear-gradient(#e3e3dd 1px, transparent 1px), linear-gradient(90deg, #e3e3dd 1px, transparent 1px);
  background-size: 36px 36px;
}
g {
  cursor: pointer;
  font: 700 18px sans-serif;
}
g:focus-visible circle,
g[aria-pressed='true'] circle {
  stroke: var(--ink);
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
.viewport > svg {
  top: 48px;
  height: calc(100% - 48px);
}
.rows {
  padding: 6px 12px;
  overflow: auto;
  height: calc(100vh - 280px);
  min-height: 420px;
  border-left: 1px solid var(--line);
}
.rows button {
  width: 100%;
  text-align: left;
  padding: 12px 8px;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}
.rows button[aria-pressed='true'] {
  background: var(--tint);
}
.point-id {
  display: inline-block;
  min-width: 24px;
  padding: 0 4px;
  line-height: 24px;
  margin-right: 8px;
  color: white;
  text-align: center;
  border-radius: 14px;
  font-size: 13px;
  font-weight: 600;
}
.rows p {
  padding: 6px 8px;
  font-size: 13px;
}
.rows button + p {
  margin-top: 12px;
  color: var(--danger);
  font-weight: 650;
}
time {
  float: right;
  color: var(--muted);
  font-size: 13px;
}
b {
  display: block;
  margin: 4px 0 0 32px;
  overflow-wrap: anywhere;
  font-size: 16px;
}
@media (max-width: 980px) {
  .board.card {
    grid-template-columns: minmax(0, 1fr);
    padding: 0;
  }
  .viewport {
    min-height: clamp(250px, 50vw, 400px);
  }
  .rows {
    min-height: 0;
    height: auto;
    max-height: 350px;
    border-left: 0;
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
  g {
    font-size: 34px;
  }
  circle {
    r: 34px;
    stroke-width: 4;
  }
  g[aria-pressed='true'] circle {
    r: 40px;
  }
}
</style>
