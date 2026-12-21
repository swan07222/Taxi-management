<script setup lang="ts">
// The numbered list beside the dispatch map, and the cars that lost contact recently.
import { beijingTime as time } from '../columns'
import { colors, labels, type Point } from '../dispatch'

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
      <span class="point-id" :style="{ background: colors[point.kind] }">{{ i + 1 }}</span>{{
        labels[point.kind]
      }}
      <time>{{ time(point.time) }}</time><b>{{ point.label }}</b>
    </button>
    <p v-if="disconnected.length">近 10 分钟失联车辆</p>
    <p v-for="d in disconnected" :key="d.plate">{{ d.plate }} · {{ time(d.lastSeenAt) }} 最后在线</p>
  </aside>
</template>
<style scoped>
.rows {
  padding: 6px 12px;
  overflow: auto;
  height: calc(100vh - 280px);
  min-height: 420px;
  border-left: 1px solid var(--line);
}
.rows button {
  background: white;
  font-size: 14px;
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
  .rows {
    min-height: 0;
    height: auto;
    max-height: 350px;
    border-left: 0;
  }
}
</style>
