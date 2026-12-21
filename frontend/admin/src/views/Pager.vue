<script setup lang="ts">
import { busy } from '../session'
defineProps<{ page: number; more: boolean; empty: boolean }>()
defineEmits<{ go: [page: number] }>()
</script>
<template>
  <p v-if="empty" class="empty">{{ busy ? '正在加载…' : '暂无记录' }}</p>
  <footer>
    <button :disabled="!page || busy" @click="$emit('go', page - 1)">上一页</button>第 {{ page + 1 }} 页
    <button :disabled="!more || busy" @click="$emit('go', page + 1)">下一页</button>
  </footer>
</template>
