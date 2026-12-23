<script setup lang="ts">
// The numbered list beside the dispatch map, and the cars that lost contact recently.
import { beijingTime as time } from '../lib/columns'
import { VehicleIcon, MapLocationIcon } from 'tdesign-icons-vue-next'
import { colors, labels, type Point } from '../lib/dispatch'

defineProps<{ points: Point[]; selected: number; disconnected: { plate: string; lastSeenAt: number }[] }>()
const emit = defineEmits<{ choose: [i: number] }>()
</script>
<template>
  <aside class="rows" aria-label="位置列表">
    <button
      v-for="(point, i) in points"
      :key="i"
      :id="'point-' + i"
      :aria-pressed="selected === i"
      @click="emit('choose', i)"
    >
      <span class="kind-icon" aria-hidden="true"
        ><VehicleIcon v-if="['free', 'busy', 'paused'].includes(point.kind)" /><MapLocationIcon v-else
      /></span>
      <span class="location"
        ><b>{{ point.label }}</b
        ><time
          ><span class="point-id" :style="{ background: colors[point.kind] }">{{ i + 1 }}</span
          >{{ time(point.time) }}</time
        ></span
      >
      <span class="kind">{{ labels[point.kind] }}</span>
    </button>
    <p v-if="disconnected.length">近 10 分钟失联车辆</p>
    <p v-for="d in disconnected" :key="d.plate">{{ d.plate }} · {{ time(d.lastSeenAt) }} 最后在线</p>
  </aside>
</template>
<style scoped>
.rows {
  padding: 0 22px 12px;
  overflow: auto;
  height: clamp(365px, calc(100vh - 300px), 670px);
  min-height: 365px;
}
.rows button {
  background: var(--surface);
  font-size: 14px;
  width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 73px;
  padding: 12px 0;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}
.rows button[aria-pressed='true'] {
  background: var(--select-bg);
  box-shadow: inset 3px 0 0 var(--accent);
}
.kind-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 13px;
  background: var(--accent-tint);
  color: var(--accent-ink);
  font-size: 19px;
}
.location {
  flex: 1;
  min-width: 0;
}
.kind {
  font-size: 12px;
  color: var(--ink-2);
}
.point-id {
  display: inline-block;
  min-width: 17px;
  padding: 0 4px;
  line-height: 17px;
  margin-right: 8px;
  color: var(--on-kind);
  text-align: center;
  border-radius: 14px;
  font-size: 10px;
  font-weight: 600;
}
.rows p {
  padding: 6px 8px;
  font-size: 14px;
}
.rows button + p {
  margin-top: 12px;
  color: var(--danger);
  font-weight: 650;
}
time {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
b {
  display: block;
  margin-bottom: 4px;
  overflow-wrap: anywhere;
  font-size: 14px;
}
@media (max-width: 980px) {
  .rows {
    min-height: 0;
    height: auto;
    max-height: 350px;
    border-left: 0;
  }
}
</style>
