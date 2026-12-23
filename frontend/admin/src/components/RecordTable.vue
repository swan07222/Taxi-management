<script setup lang="ts">
// The paged record table shared by the staff list views. Each view supplies the column labels, the
// cell text and the row actions; paging and the empty state live here.
import type { Row } from '../lib/api'
import Pager from './Pager.vue'
withDefaults(
  defineProps<{
    header: Record<string, string>
    items: Row[]
    page: number
    more: boolean
    text: (row: Row, key: string) => string
    rowClass?: (row: Row) => Record<string, boolean>
    actions?: boolean
    hidePager?: boolean
    failed?: boolean
    total?: number
  }>(),
  { rowClass: () => ({}), actions: true, failed: false, total: undefined },
)
defineEmits<{ go: [page: number] }>()
</script>
<template>
  <table>
    <thead>
      <tr>
        <th v-for="(label, key) in header" :key="key">{{ label }}</th>
        <th v-if="actions" class="actions">操作</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="row in items" :key="row._id" :class="rowClass(row)">
        <td v-for="(label, key) in header" :key="key" :data-label="label">
          <span v-if="key === 'status'" :class="['pill', 'pill-' + row.status]">{{
            text(row, String(key))
          }}</span>
          <span
            v-else-if="key === 'online' || key === 'handled'"
            :class="['pill', row[key] ? 'pill-completed' : key === 'handled' ? 'pill-pending' : '']"
            >{{ text(row, String(key)) }}</span
          >
          <template v-else>{{ text(row, String(key)) }}</template>
          <slot name="cell" :row="row" :column="String(key)" />
        </td>
        <td v-if="actions" class="actions"><slot name="actions" :row="row" /></td>
      </tr>
    </tbody>
  </table>
  <Pager
    v-if="!hidePager"
    :page="page"
    :more="more"
    :empty="!items.length"
    :failed="failed"
    :total="total"
    @go="$emit('go', $event)"
  />
</template>
