<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { api, can, type Row } from '../api'
import { columns, display, sections } from '../columns'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

// Simple lists with at most one action per row: passengers, feedback and the audit log.
const props = defineProps<{ area: 'passengers' | 'feedback' | 'logs' }>()
const list = computed(() => usePagedList(props.area))
const header = computed(() => columns[props.area]!)
onMounted(() => list.value.reload(0))
watch(
  () => props.area,
  () => list.value.reload(0),
)
function label(row: Row) {
  if (props.area === 'passengers' && can('passengerStatus')) return row.status === 'active' ? '封禁' : '解封'
  if (props.area === 'feedback') return row.handled ? '' : '标记处理'
  return ''
}
function act(row: Row) {
  const reason =
    props.area === 'passengers' && row.status === 'active' ? window.prompt('请填写封禁原因')?.trim() : ''
  if (props.area === 'passengers' && row.status === 'active' && !reason) return
  if (!window.confirm('确认' + label(row) + '？')) return
  void run(async () => {
    await api(props.area === 'feedback' ? 'handleFeedback' : 'passengerStatus', {
      id: row._id,
      reason,
      enabled: row.status !== 'active',
    })
    await list.value.load(list.value.page.value)
  })
}
</script>
<template>
  <header>
    <h1>{{ sections[area] }}</h1>
    <t-button variant="outline" :loading="busy" @click="list.reload()">刷新</t-button>
  </header>
  <section class="card records">
    <table>
      <thead>
        <tr>
          <th v-for="(text, key) in header" :key="key">{{ text }}</th>
          <th v-if="area !== 'logs'" class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in list.items.value" :key="row._id">
          <td v-for="(labelText, key) in header" :key="key" :data-label="labelText">
            {{ display(row, String(key)) }}
          </td>
          <td v-if="area !== 'logs'" class="actions">
            <button
              v-if="label(row)"
              :class="{ danger: area === 'passengers' && row.status === 'active' }"
              :disabled="busy"
              @click="act(row)"
            >
              {{ label(row) }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager
      :page="list.page.value"
      :more="list.more.value"
      :empty="!list.items.value.length"
      @go="list.reload"
    />
  </section>
</template>
