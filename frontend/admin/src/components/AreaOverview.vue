<script setup lang="ts">
import { computed } from 'vue'
import { kinds, type Area, type Hot, type Spot } from '../lib/areas'

const props = defineProps<{ areas: Area[]; spots: Spot[]; hot: Hot[] }>()
// Fit the coordinates already returned for this operator. No extra location requests.
const sketch = computed(() => {
  const points = [
    ...props.spots.map((s) => ({ ...s.location, name: s.name, enabled: s.enabled, count: 0 })),
    ...props.hot.map((h) => ({ ...h, name: h.address || '热门上车地点', enabled: true })),
  ]
  const positions = [
    ...props.areas.flatMap((area) => area.polygon),
    ...points.map(({ longitude, latitude }) => [longitude, latitude]),
  ]
  if (!positions.length) return
  let west = Infinity,
    east = -Infinity,
    south = Infinity,
    north = -Infinity
  for (const [x, y] of positions) {
    west = Math.min(x, west)
    east = Math.max(x, east)
    south = Math.min(y, south)
    north = Math.max(y, north)
  }
  const midLat = (north + south) / 2
  const midLon = (west + east) / 2
  const aspect = Math.cos((midLat * Math.PI) / 180)
  const scale = Math.min(560 / Math.max((east - west) * aspect, 1e-6), 210 / Math.max(north - south, 1e-6))
  function project(x: number, y: number) {
    return [300 + (x - midLon) * aspect * scale, 125 - (y - midLat) * scale]
  }
  return {
    outlines: props.areas.map((a) => ({
      ...a,
      vertices: a.polygon.map(([x, y]) => project(x, y).join(',')).join(' '),
    })),
    markers: points.map((p) => ({ ...p, xy: project(p.longitude, p.latitude) })),
  }
})
</script>
<template>
  <section v-if="sketch" class="card geography">
    <header>
      <h2>位置示意图</h2>
      <small>北向上 · 虚线表示停用</small>
    </header>
    <svg viewBox="0 0 600 250" role="img" aria-label="当前列表的区域边界与位置分布">
      <polygon
        v-for="a in sketch.outlines"
        :key="a._id"
        :points="a.vertices"
        :class="[a.kind, { inactive: !a.enabled }]"
      >
        <title>{{ a.name }} · {{ kinds[a.kind] }}</title>
      </polygon>
      <circle
        v-for="(m, i) in sketch.markers"
        :key="i"
        :cx="m.xy[0]"
        :cy="m.xy[1]"
        :r="m.count ? Math.min(14, 4 + Math.sqrt(m.count)) : 6"
        :class="{ inactive: !m.enabled }"
      >
        <title>{{ m.name }}{{ m.count ? ' · ' + m.count + ' 次' : '' }}</title>
      </circle>
    </svg>
    <div v-if="areas.length" class="tools">
      <span v-for="(label, key) in kinds" :key="key" :class="key">{{ label }}</span>
    </div>
  </section>
</template>
<style scoped>
.geography {
  margin-bottom: 16px;
}
header {
  margin-bottom: 10px;
}
h2 {
  margin: 0;
}
svg {
  display: block;
  width: 100%;
  height: clamp(168px, 24vw, 310px);
  border-radius: 10px;
  background:
    radial-gradient(var(--map-grid) 1px, transparent 1px) 0 0/16px 16px,
    var(--map-bg);
}
polygon,
circle {
  fill: currentColor;
  stroke: currentColor;
  stroke-width: 2;
  fill-opacity: 0.14;
  vector-effect: non-scaling-stroke;
}
circle {
  color: var(--link);
  fill-opacity: 0.75;
}
.city {
  color: var(--success);
}
.key {
  color: var(--warn);
}
.blocked {
  color: var(--danger);
}
.inactive {
  stroke-dasharray: 4 4;
  fill-opacity: 0.04;
}
.tools {
  margin-top: 10px;
  font-size: 14px;
}
span:before {
  content: '';
  display: inline-block;
  width: 9px;
  height: 9px;
  background: currentColor;
  border-radius: 3px;
  margin-right: 5px;
}
</style>
