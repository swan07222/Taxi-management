<script setup lang="ts">
// The schematic shown while the street map is loading or unavailable: north up, relative positions.
import { colors, type Point } from '../lib/dispatch'

defineProps<{ points: Point[]; plotted: { x: number; y: number }[]; selected: number }>()
const emit = defineEmits<{ choose: [i: number] }>()
</script>
<template>
  <svg viewBox="0 0 900 600" aria-label="车辆与上车点相对位置">
    <g
      v-for="(pos, i) in plotted"
      :key="i"
      :transform="'translate(' + pos.x + ' ' + pos.y + ')'"
      role="button"
      tabindex="0"
      :aria-label="i + 1 + ' · ' + points[i].label"
      :aria-pressed="selected === i"
      @keydown.enter.prevent="emit('choose', i)"
      @keydown.space.prevent="emit('choose', i)"
      @click="emit('choose', i)"
    >
      <image
        v-if="['free', 'busy', 'paused'].includes(points[i].kind)"
        :href="'./driver.png'"
        x="-25"
        y="-55"
        width="50"
        height="50"
      />
      <circle
        :r="selected === i ? 23 : 17"
        :fill="colors[points[i].kind]"
        stroke="var(--surface)"
        stroke-width="3"
      />
      <text dy=".35em" text-anchor="middle" fill="var(--on-kind)">{{ i + 1 }}</text>
    </g>
  </svg>
</template>
<style scoped>
svg {
  position: absolute;
  inset: 0;
  top: 48px;
  width: 100%;
  height: calc(100% - 48px);
  background-image:
    linear-gradient(var(--map-grid) 1px, transparent 1px),
    linear-gradient(90deg, var(--map-grid) 1px, transparent 1px);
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
@media (max-width: 620px) {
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
