<script setup lang="ts">
import { busy } from '../lib/session'
defineProps<{ page: number; more: boolean; empty: boolean; failed?: boolean; total?: number }>()
defineEmits<{ go: [page: number] }>()
</script>
<template>
  <p v-if="empty && failed && !busy" class="empty">
    加载失败 · <button type="button" class="retry" @click="$emit('go', page)">重试</button>
  </p>
  <p v-else-if="empty" class="empty">{{ busy ? '正在加载…' : '暂无记录' }}</p>
  <footer>
    <span v-if="failed && !empty && !busy" class="flag"
      >刷新失败，显示的是上次结果 · <button type="button" @click="$emit('go', page)">重试</button></span
    >
    <span v-if="total !== undefined" class="total">共 {{ total.toLocaleString('zh-CN') }} 条</span>
    <button :disabled="!page || busy" @click="$emit('go', page - 1)">上一页</button>第 {{ page + 1 }} 页
    <button :disabled="!more || busy" @click="$emit('go', page + 1)">下一页</button>
  </footer>
</template>
<style scoped>
.retry {
  font-size: 14px;
  font-weight: 550;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--tint);
  border: 1px solid transparent;
}
.total {
  margin-right: auto;
  color: var(--muted);
}
</style>
