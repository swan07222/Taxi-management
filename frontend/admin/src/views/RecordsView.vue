<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { api, can, type Row } from '../lib/api'
import { columns, display, sections } from '../lib/columns'
import { askReason, confirmOnce } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { busy, commit } from '../lib/session'
import RecordTable from '../components/RecordTable.vue'

// Simple lists with at most one action per row: feedback and the audit log.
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
async function act(row: Row) {
  let reason = ''
  if (props.area === 'passengers' && row.status === 'active') {
    const typed = await askReason('封禁乘客', '封禁原因', { danger: true, confirmText: '封禁' })
    if (!typed) return
    reason = typed
  } else if (!(await confirmOnce('确认' + label(row) + '？', { confirmText: label(row) }))) return
  void commit(async () => {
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
    <RecordTable
      :header="header"
      :items="list.items.value"
      :page="list.page.value"
      :more="list.more.value"
      :failed="list.failed.value"
      :total="list.total.value"
      :text="(row, key) => display(row, key)"
      :actions="area !== 'logs'"
      @go="list.reload"
    >
      <template #actions="{ row }">
        <button
          v-if="label(row)"
          :class="{ danger: area === 'passengers' && row.status === 'active' }"
          :disabled="busy"
          @click="act(row)"
        >
          {{ label(row) }}
        </button>
      </template>
    </RecordTable>
  </section>
</template>
