<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { api, can } from '../lib/api'
import {
  cluster,
  frame,
  labels,
  loadMap,
  normalize,
  streetMap,
  type Snapshot,
  type Point,
} from '../lib/dispatch'

const props = defineProps<{ updated: number }>()
const key = import.meta.env.VITE_TENCENT_MAP_KEY
const cars = ref<Point[]>([])
const positions = computed(() => (cars.value.length ? frame(cluster(cars.value)).positions : []))
const types = ['free', 'busy', 'paused'] as const
const error = ref(false)
const partial = ref(false)
const street = ref<HTMLElement>()
const ready = ref(false)
let map: ReturnType<typeof streetMap> | undefined

watch(
  () => props.updated,
  async (updated, _, cleanup) => {
    if (!updated || !can('dispatch')) return
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    try {
      const snapshot = normalize(await api<Snapshot>('dispatch', {}))
      if (cancelled) return
      cars.value = snapshot.points.filter((p) => types.some((kind) => p.kind === kind))
      partial.value = !!(snapshot.truncated || snapshot.missing)
      error.value = false
    } catch {
      if (cancelled) return
      error.value = true
      cars.value = []
    }
    if (!key || !cars.value.length) {
      map?.update([])
      return
    }
    try {
      const sdk = await loadMap(key)
      if (cancelled || !street.value) return
      map ??= streetMap(sdk, street.value, cars.value[0], (i) => {
        if (cars.value[i]) map?.focus(cars.value[i])
      })
      map.update(cars.value)
      map.fit(cars.value)
      ready.value = true
    } catch {
      if (cancelled) return
      map?.destroy()
      map = undefined
      ready.value = false
    }
  },
  { immediate: true },
)
onUnmounted(() => map?.destroy())
</script>
<template>
  <div class="fleet">
    <div ref="street" class="street" :class="{ hidden: !ready || !cars.length }"></div>
    <p v-if="!cars.length">{{ error ? '位置暂时不可用' : !updated ? '正在加载…' : '暂无车辆位置' }}</p>
    <div v-else-if="!ready" class="plot" aria-label="车辆相对位置，北向上，邻近车辆合并展示">
      <img
        v-for="(pos, i) in positions"
        :key="i"
        :src="'./driver.png'"
        alt=""
        :style="{ left: pos.x / 9 + '%', top: pos.y / 6 + '%' }"
      />
    </div>
    <small v-if="cars.length && (!ready || partial)"
      >{{ !ready ? '位置示意图 · 北向上' : '' }}{{ partial ? ' 部分位置' : '' }}</small
    >
    <div v-if="cars.length" class="fleet-counts">
      <span v-for="kind in types" :key="kind" :class="kind"
        >{{ labels[kind] }}　{{ cars.filter((p) => p.kind === kind).length }}</span
      >
    </div>
  </div>
</template>
<style scoped>
.fleet {
  background: var(--map-bg);
  position: relative;
  display: grid;
  place-items: center;
  min-height: 230px;
  flex: 1;
}
.street,
.plot {
  position: absolute;
  inset: 0;
}
.street.hidden {
  visibility: hidden;
}
.plot {
  bottom: 46px;
  background-image:
    linear-gradient(var(--map-grid) 1px, transparent 1px),
    linear-gradient(90deg, var(--map-grid) 1px, transparent 1px);
  background-size: 28px 28px;
}
.plot img {
  position: absolute;
  width: 18px;
  transform: translate(-50%, -50%);
}
small {
  position: absolute;
  left: 8px;
  top: 6px;
  padding: 2px 8px;
  background: var(--surface);
  border-radius: 10px;
}
.fleet-counts {
  display: flex;
  justify-content: space-around;
  align-items: center;
  position: absolute;
  bottom: 13px;
  inset-inline: 16px;
  background: var(--surface);
  border-radius: 16px;
  min-height: 39px;
  font-size: 12px;
  font-weight: 600;
  box-shadow: var(--shadow);
}
span::before {
  content: '';
  display: inline-block;
  border-radius: 50%;
  background: var(--success);
  width: 7px;
  height: 7px;
  margin-right: 6px;
}
.busy::before {
  background: var(--accent-down);
}
.paused::before {
  background: var(--ink-3);
}
</style>
